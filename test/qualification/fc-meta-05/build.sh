#!/usr/bin/env bash
# Run with bash. Keep deployment credentials out of dependency installation and builds.
set -euo pipefail
umask 077
unset FASTLY_API_TOKEN
here=$(cd "$(dirname "$0")" && pwd)
packs=$(realpath "$1")
receipt=$(realpath "$2")
sdk=$(realpath "$3/packages/provider-fastly/node_modules")
mkdir "$4"
cd "$4"
export PATH="$sdk/.bin:$PATH"
mkdir -p consumer/packs control/.pulse js/.pulse
cp "$receipt/package-lock.json" consumer/
cp "$receipt/observed/config.ts" control/.pulse/
cp "$here/control.ts" control/app.ts
cp "$here/probe.ts" js/app.ts
cp "$here/probe-config.ts" js/.pulse/config.ts
python3 -I - "$packs" "$receipt" "$here" <<'PY'
import hashlib, json, secrets, sys
from pathlib import Path

packs, receipt, here = map(Path, sys.argv[1:])
run = json.loads((receipt / 'receipt.json').read_text())
report = (receipt / 'observations.json').read_bytes()
wasm = (receipt / 'observed/main.wasm').read_bytes()
if (run['status'] != 'passed' or run['observations']['report'] != hashlib.sha256(report).hexdigest()
        or json.loads(report)['wasm'] != hashlib.sha256(wasm).hexdigest()):
    raise ValueError('Require a matching installed --observations run')
Path('observed.wasm').write_bytes(wasm)
for pkg in run['packages']:
    source = receipt if pkg['name'] == '@pulse-compute/fastly-cache' else packs
    name = pkg['tarball']
    data = (source / name).read_bytes()
    if Path(name).name != name or hashlib.sha256(data).hexdigest() != pkg['sha256']:
        raise ValueError('Tarball mismatch')
    (Path('consumer/packs') / name).write_bytes(data)
deps = json.loads(Path('consumer/package-lock.json').read_text())['packages']['']['dependencies']
manifest = dict(name='installed-cache-check', private=True, dependencies=deps,
                overrides={key: '$' + key for key in deps})
Path('consumer/package.json').write_text(json.dumps(manifest))
guard = secrets.token_hex(24)
Path('guard').write_text(guard)
driver = (here / 'driver.js').read_text()
Path('driver.js').write_text(driver.replace('CONTROL_SHA256', hashlib.sha256(guard.encode()).hexdigest()))
PY
(cd consumer && npm ci --offline --ignore-scripts --no-audit --no-fund)
for role in control js; do
  ln -s ../consumer/node_modules "$role/node_modules"
  (cd "$role" && node --no-global-search-paths node_modules/@pulse-compute/cli/bin/pulse.js build --json >build.json)
done
(
  cd js/out
  mkdir -p node_modules bin
  ln -s "$sdk/esbuild" node_modules/esbuild
  npm run build
)
cp control/out/bin/main.wasm control.wasm
cp js/out/bin/main.wasm js.wasm
js-compute-runtime driver.js driver.wasm
sha256sum control.wasm observed.wasm js.wasm driver.wasm | tee SHA256SUMS

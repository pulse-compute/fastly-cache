#!/usr/bin/env bash
unset FASTLY_API_TOKEN
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath "$2")
cd "$1"
python3 -I - "$here" <<'PY'
from pathlib import Path
import sys,hashlib,secrets
guard = secrets.token_hex(24)
Path('guard').write_text(guard)
s = (Path(sys.argv[1])/'driver.js').read_text()
Path('driver.js').write_text(s.replace('CONTROL_SHA256',hashlib.sha256(guard.encode()).hexdigest()))
PY
"$sdk/.bin/js-compute-runtime" --exclude-sources driver.js driver.wasm
sha256sum plain.wasm inspect.wasm renew.wasm probe.wasm driver.wasm >SHA256SUMS

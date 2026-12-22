#!/usr/bin/env bash
# Rebuild the protected reader and instrumented companion inside the current consumer.
set -euo pipefail
unset FASTLY_API_TOKEN
archive=$(realpath "$1")
packs=$(realpath "$2")
ordinary=$(realpath "$3")
mkdir "$4"
cd "$4"
mkdir packs .pulse
cp "$ordinary"/package-lock.json .
cp "$ordinary"/*.tgz "$packs"/*.tgz packs/
node -e 'const dependencies=require("./package-lock.json").packages[""].dependencies;console.log(JSON.stringify({private:true,name:"installed-cache-check",dependencies,overrides:Object.fromEntries(Object.keys(dependencies).map(k=>[k,"$"+k]))}))' > manifest.tmp
mv manifest.tmp package.json
npm ci --offline --ignore-scripts --no-audit --no-fund
cp "$archive/runner/guests/app.ts" .
cp "$archive/runner/guests/config-4000.ts" .pulse/config.ts
node --no-global-search-paths node_modules/@pulse-compute/cli/bin/pulse.js build --json >build.json
sha256sum out/bin/main.wasm "$archive/runner/guests/application-4000.wasm"
cmp out/bin/main.wasm "$archive/runner/guests/application-4000.wasm"
node "$archive/consumer/probe.cjs"

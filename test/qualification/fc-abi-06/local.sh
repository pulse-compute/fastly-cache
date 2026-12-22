#!/usr/bin/env bash
set -euo pipefail
unset FASTLY_API_TOKEN
here=$(cd "$(dirname "$0")" && pwd)
node "$here/diagnostic.cjs" "$1"
cd "$1"
"$PULSE_VICEROY_BIN" probe.wasm --addr 127.0.0.1:18971 >probe.log 2>&1 &
pid=$!
trap 'kill "$pid" || true' EXIT
kill -0 "$pid"
sleep 1
curl -fsS --max-time 8 -H "x-abi-run: 00112233445566778899001122334455" http://127.0.0.1:18971/ >probe.json
node - <<'JS'
const assert = require('node:assert/strict');
const [plain, inspect, renew] = require('./probe.json');
for (const arm of [plain,inspect,renew]) {
  assert.equal(arm[0][1],'filled');
  assert.equal(arm[2][2],7);
  assert.equal(arm[3][1],'hit');
  assert.equal(arm[4][13],0);
  assert.equal(arm[6][1],'cancelled');
  assert.equal(arm[8][1],'cancelled');
  assert.equal(arm[10][1],'hit');
}
assert.equal(renew[1][1],'refreshed');
assert.equal(renew[1][7],0);
assert.equal(plain[10][5],0);
assert.equal(inspect[10][5],5);
assert.equal(inspect[10][6],3);
JS

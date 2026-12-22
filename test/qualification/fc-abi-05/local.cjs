const { readFileSync, writeFileSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { hash, randomBytes } = require('node:crypto');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const assert = require('node:assert/strict');

async function main() {
  const dir = resolve(process.argv[2]);
  const manifestFile = join(dir, 'fastly.toml'), wasmFile = join(dir, 'overlap.wasm');
  const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct',
    viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'cache-overlap' }));
  const service = await cli.startFastlyComputeServe({ launcher, packageRoot: dir, manifestFile, wasmFile,
    env: { RUST_LOG: 'viceroy_lib=trace,viceroy=trace', NO_COLOR: '1' } });
  try {
    const res = await fetch(service.baseUrl + '/trial', { headers: { 'x-abi-run': randomBytes(16).toString('hex') },
      signal: AbortSignal.timeout(10000), redirect: 'error' });
    const text = await res.text();
    assert.equal(res.status, 200, text.slice(0, 160));
    const rows = JSON.parse(text);
    writeFileSync(join(dir, 'local.json'), JSON.stringify({ wasm: hash('sha256', readFileSync(wasmFile)), rows }, null, 2));
    for (const row of rows) console.log(row.scenario, row.owner.after, row.peer?.state, row.verify.before);
  } finally {
    await service.stop();
    writeFileSync(join(dir, 'local.log'), service.logs.stdout + service.logs.stderr);
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

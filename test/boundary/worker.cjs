'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const { build, returningSha256 } = require('./probe.cjs');
const check = require('./host.cjs');
const cases = require('./cases.cjs');

const output = process.argv[2];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function recover(wasmFile) {
  if (!process.env.PULSE_VICEROY_BIN) return { status: 'skipped' };
  const launcher = cli.inspectFastlyComputeLauncher({
    launcherKind: 'viceroy-direct', viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true
  });
  const manifestFile = resolve('fastly.toml');
  // The three paths below never call the backend.
  fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'cache-boundary',
    backends: { origin: { url: 'http://127.0.0.1:1/', useSni: false } } }));
  const service = await cli.startFastlyComputeServe({ launcher, manifestFile, wasmFile });
  const requests = [];
  try {
    for (const [path, status, body] of [['/trap', 500], ['/fill', 200, 'filled'], ['/fill', 200, 'hit:Featured']]) {
      const response = await fetch(service.baseUrl + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
      const text = await response.text();
      assert.equal(response.status, status, path);
      if (body !== undefined) assert.equal(text, body);
      requests.push({ path, status: response.status, body });
    }
  } finally {
    await service.stop();
  }
  return { status: 'passed', version: launcher.inspection.version,
    sha256: hash(fs.readFileSync(launcher.inspection.binary)), requests };
}

async function main() {
  const guests = {};
  for (const id of ['optional', 'required', 'cancel']) guests[id] = fs.readFileSync(join(output, id, 'main.wasm'));
  // Hold every route and hook fixed. Vary just the presence of a backend
  // effect in the plan. Neither replay request takes the /await branch.
  const source = fs.readFileSync('handler.ts', 'utf8');
  const fetchValue = "await ctx.fetch('https://origin.test/value').text()";
  assert.equal(source.split(fetchValue).length, 2);
  fs.writeFileSync('cache-only.ts', source.replace(fetchValue, "'Featured'"));
  for (const [id, file] of [['probe', 'handler.ts'], ['cache-only', 'cache-only.ts']]) {
    guests[id] = build(file);
    fs.copyFileSync(file, join(output, id + '.ts'));
    fs.writeFileSync(join(output, id + '.wasm'), guests[id]);
  }
  const rows = cases.map(test => {
    try { return check(guests[test.guest], test); }
    catch (error) { console.error('Failed boundary case', test.name); throw error; }
  });
  const wasm = Object.fromEntries(Object.entries(guests).map(([id, bytes]) => [id, hash(bytes)]));
  const recovery = await recover(join(output, 'probe.wasm'));
  const report = { status: 'passed', returningSha256, wasm, reserveMs: 250,
    requestMs: { optional: 1000, required: 4000, cancel: 1000, probe: 1000, 'cache-only': 1000 },
    capsMs: { optional: 150, required: 1000, cancel: 150, probe: 150, 'cache-only': 150 },
    clockUnit: 'ns', selectUnit: 'ms', cases: rows, recovery };
  fs.writeFileSync(join(output, 'boundary.json'), JSON.stringify(report, null, 2) + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

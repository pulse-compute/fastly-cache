'use strict';
// The installed Wasm must preserve the representation and transaction outcome,
// even if either host measurement fails or contradicts the state bits.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hash } = require('node:crypto');
const { join } = require('node:path');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const check = require('./host.cjs');

const output = process.argv[2];
const wasm = {}, cases = [];
const fields = ['x-age-ns', 'x-max-age-ns', 'x-remaining-ns'];
const start = 'start select acquire state';
const measured = start + ' get_age_ns get_max_age_ns';
const hit = measured + ' length body readerClose close';
const fill = ' insert write publish close';
const unknown = 'unavailable';
const limit = (1n << 64n) - 1n;

function controlled(bytes, guest, cap) {
  function replay(name, age, maximum, expected, overrides = {}) {
    const test = { name, guest, ticks: cap, hit: true, events: hit, body: 'Featured',
      freshness: { get_age_ns: age, get_max_age_ns: maximum }, ...overrides };
    const row = check(bytes, test);
    const headers = new Map(row.headers);
    const actual = fields.map(field => headers.get(field));
    assert.deepEqual(actual, expected ?? [undefined, undefined, undefined], name);
    cases.push({ guest, name, events: row.events, status: row.status, body: row.body,
      ...(expected && { readings: actual }) });
  }
  replay('fresh', 3n, 11n, ['3', '11', '8']);
  replay('initial age', 5000000001n, 30000000000n, ['5000000001', '30000000000', '24999999999']);
  replay('zero', 0n, 0n, ['0', '0', '0']);
  replay('exact expiry', 55n, 55n, ['55', '55', '0']);
  replay('older', 56n, 55n, ['56', '55', '0']);
  replay('one ns before u64 maximum', limit - 1n, limit, ['18446744073709551614', '18446744073709551615', '1']);
  replay('unsigned difference', 0n, limit, ['0', '18446744073709551615', '18446744073709551615']);
  replay('missing age', 10, 50n, [unknown, '50', unknown]);
  replay('missing maximum', 42n, 10, ['42', unknown, unknown]);
  replay('zero age, failed maximum', 0n, 1, ['0', unknown, unknown]);
  replay('both fail', 1, 5, [unknown, unknown, unknown]);
  replay('cold owner', 1, 1, null, { hit: false, events: start + fill });
  replay('stale owner', 5, 10, null, { hit: false, state: 15, events: measured + fill });
  const unavailable = { hit: false, status: 503, body: 'Unavailable' };
  replay('stale follower', 1n, 10n, null, { ...unavailable, state: 7, events: measured + ' close' });
  replay('failed stale follower readings', 1, 1, null, { ...unavailable, state: 7, events: measured + ' close' });
  replay('no object', 0n, 0n, null, { ...unavailable, state: 0, events: start + ' close' });
  replay('timeout', 0n, 0n, null, { ...unavailable, noReady: true, wake: cap * 1000000, events: 'start select drop' });
  replay('read failure', 1n, 2n, null, { ...unavailable, hit: true, fail: 'length', events: measured + ' length close' });
}

async function main() {
  const launcher = process.env.PULSE_VICEROY_BIN && cli.inspectFastlyComputeLauncher({
    launcherKind: 'viceroy-direct', viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  const local = launcher ? { status: 'passed', version: launcher.inspection.version,
    sha256: hash('sha256', fs.readFileSync(launcher.inspection.binary)), hits: [] } : { status: 'skipped' };
  for (const [guest, cap] of [['inspect', 150], ['inspectRequired', 1000]]) {
    const dir = join(output, guest);
    const wasmFile = join(dir, 'main.wasm');
    const bytes = fs.readFileSync(wasmFile);
    wasm[guest] = hash('sha256', bytes);
    controlled(bytes, guest, cap);
    if (!launcher) continue;
    const manifestFile = join(dir, 'fastly.toml');
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'cache-freshness' }));
    const service = await cli.startFastlyComputeServe({ launcher, packageRoot: dir, manifestFile, wasmFile,
      env: { RUST_LOG: 'viceroy_lib=trace,viceroy=trace', NO_COLOR: '1' } });
    try {
      for (const path of ['/cold', '/warm']) {
        const res = await fetch(service.baseUrl + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
        assert.equal(res.status, 200);
        assert.equal(await res.text(), 'Featured');
        const values = fields.map(field => res.headers.get(field));
        if (path === '/cold') assert.deepEqual(values, [null, null, null]);
        else {
          for (const value of values) assert.match(value, /^\d+$/);
          const [age, max, remaining] = values.map(BigInt);
          assert.equal(max, 30000000000n);
          assert.equal(age + remaining, max);
          local.hits.push({ guest, ageNs: values[0], maxAgeNs: values[1], remainingNs: values[2] });
        }
      }
    } finally {
      await service.stop();
    }
    const calls = Array.from(service.logs.stdout.matchAll(/module="fastly_cache" function="(\w+)"\}: result=(.*)/g), m => {
      assert.match(m[2], /^Ok\(/);
      return m[1];
    });
    const lookup = ['transaction_lookup_async', 'cache_busy_handle_wait', 'get_state'];
    assert.deepEqual(calls, [...lookup, 'transaction_insert', 'close',
      ...lookup, 'get_age_ns', 'get_max_age_ns', 'get_length', 'get_body', 'close']);
  }
  fs.writeFileSync(join(output, 'freshness.json'), JSON.stringify({ wasm, cases, local }, null, 2) + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

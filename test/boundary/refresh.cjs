'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hash } = require('node:crypto');
const { join } = require('node:path');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const check = require('./host.cjs');

const output = process.argv[2];
const wasm = {}, cases = [];
const start = 'start select acquire state';
const getters = 'get_age_ns get_max_age_ns get_hits get_stale_while_revalidate_ns get_user_metadata';
const found = start + ' ' + getters;
const update = found + ' update close';
const cancel = found + ' cancel close';
const proof = Buffer.from('v1:r1:original');

function controlled(bytes, guest, cap, budget) {
  function replay(name, path, body, events, options = {}) {
    const row = check(bytes, { name, guest, path, body, ticks: cap, events, state: 15,
      metadata: { bytes: proof, status: 0 },
      freshness: { get_age_ns: 2000000000n, get_max_age_ns: 1000000000n, get_hits: 1n,
        get_stale_while_revalidate_ns: 120000000000n }, ...options });
    cases.push({ guest, name, events: row.events, body: row.body, cleanupFailed: row.cleanupFailed });
  }
  replay('owner', '/renew', 'refreshed', update);
  replay('found owner without usable bit', '/renew', 'refreshed', update, { state: 9 });
  replay('consumed', '/duplicate', 'refreshed:error', update);
  replay('denied', '/deny', 'ineligible', cancel);
  replay('winner changed', '/changed', 'ineligible', cancel);
  replay('validator changed', '/different', 'ineligible', cancel);
  replay('invalid ttl', '/bad-ttl', 'ineligible', cancel);
  replay('abandoned', '/abandon', 'abandoned', cancel);
  replay('explicit cancel', '/cancel', 'cancelled', cancel);
  replay('no proof', '/renew', 'bypass', cancel, { metadata: { status: 10 } });
  replay('wrong proof', '/renew', 'bypass', cancel, { metadata: { bytes: Buffer.from('v1:r2:original'), status: 0 } });
  replay('wrong fill', '/wrong-fill', 'error', cancel);
  replay('cold refresh', '/wrong-kind', 'error', start + ' cancel close', { state: 8 });
  replay('cold insert', '/seed', 'filled', start + ' insert write publish close',
    { state: 8, record: proof, swr: 120000000000n, ttl: 1000000000n });
  replay('follower', '/renew', 'bypass', found + ' close', { state: 7 });
  replay('hit', '/verify', 'Featured', found + ' length body readerClose close', { state: 3, hit: true });
  replay('revoked hit', '/deny', 'withheld', found + ' length body readerClose close', { state: 3, hit: true });
  replay('timeout', '/renew', 'timeout', 'start select drop', { noReady: true, wake: cap * 1000000 });
  replay('skip', '/renew', 'skipped', '', { prior: (budget - 250) * 1000000, ticks: undefined });
  replay('unknown update', '/renew', 'update:unknown', update, { fail: 'update' });
  replay('close failed', '/renew', 'close:committed', update, { fail: 'close', cleanup: true });
  replay('cancel failed', '/deny', 'cancel:unknown', cancel, { fail: 'cancel', cleanup: true });
  replay('expiry before dispatch', '/renew', 'Gateway Timeout', cancel,
    { status: 504, block: 'get_user_metadata', delay: (budget - 30) * 1000000 });
  replay('expiry after dispatch', '/renew', 'Gateway Timeout', update,
    { status: 504, block: 'update', delay: (budget - 30) * 1000000 });
}

function authority(bytes) {
  function replay(name, first, current, state, body, status, events, options = {}) {
    let reads = 0, selected = false;
    const origin = {
      options: { configStore: 'pulse_config', config: { published: first } },
      record(event) { if (event === 'select') selected = true; },
      after() { return 0; },
      observe() { assert.equal(reads, 2); },
      attach({ imports, readUtf8, view }) {
        const store = imports.fastly_config_store;
        const get = store.get;
        store.get = (h, p, n, out, ...args) => {
          const result = get(h, p, n, out, ...args);
          assert.equal(readUtf8(p, n), 'published');
          if (++reads === 2) {
            assert(selected);
            new Uint8Array(view().buffer, out, 2).set(Buffer.from(current));
          }
          return result;
        };
      }
    };
    const row = check(bytes, { name, guest: 'authority', origin, state, body, status, events,
      ticks: 1000, revision: first, metadata: { bytes: proof, status: 0 },
      freshness: { get_age_ns: 2000000000n, get_max_age_ns: 1000000000n, get_hits: 1n,
        get_stale_while_revalidate_ns: 120000000000n }, ...options });
    cases.push({ guest: 'authority', name, events: row.events, body: row.body, status: row.status });
  }
  replay('permission withdrawn', 'r1', 'no', 15, 'Changed', 409, cancel);
  replay('new winning revision', 'r1', 'r2', 15, 'Changed', 409, cancel);
  replay('denied cold', 'r1', 'no', 8, 'Changed', 409, start + ' cancel close');
  replay('denied hit', 'r1', 'no', 3, 'Changed', 409, found + ' length body readerClose close', { hit: true });
  replay('unchanged', 'r1', 'r1', 15, 'Featured', 200, update);
  replay('replacement key', 'r2', 'r2', 8, 'Replaced', 200, start + ' insert write publish close', {
    value: 'Replaced', record: Buffer.from('v1:r2:replacement'), swr: 30000000000n, ttl: 60000000000n });
}

async function main() {
  const example = fs.readFileSync(join(output, 'authority', 'main.wasm'));
  wasm.authority = hash('sha256', example);
  authority(example);
  const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct',
    viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  const local = { status: 'passed', version: launcher.inspection.version, sha256: hash('sha256', fs.readFileSync(launcher.inspection.binary)),
    results: {} };
  for (const [guest, cap, budget] of [['lookupForRefresh', 150, 1000], ['lookupRequiredForRefresh', 1000, 4000]]) {
    const dir = join(output, guest);
    const wasmFile = join(dir, 'main.wasm');
    const bytes = fs.readFileSync(wasmFile);
    wasm[guest] = hash('sha256', bytes);
    controlled(bytes, guest, cap, budget);
    const manifestFile = join(dir, 'fastly.toml');
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'cache-refresh' }));
    const service = await cli.startFastlyComputeServe({ launcher, packageRoot: dir, manifestFile, wasmFile,
      env: { RUST_LOG: 'viceroy_lib=trace,viceroy=trace', NO_COLOR: '1' } });
    const rows = [];
    try {
      for (const [path, expected] of [['seed', 'filled'], ['renew', 'refreshed'], ['verify', 'Featured']]) {
        if (path === 'renew') await new Promise(resolve => setTimeout(resolve, 1250));
        const res = await fetch(service.baseUrl + '/' + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
        const body = await res.text();
        assert.equal(res.status, 200);
        assert.equal(body, expected, path + ': ' + body);
        rows.push({ path, body });
        if (path === 'verify') {
          const max = res.headers.get('x-max-age'), age = res.headers.get('x-age');
          assert.equal(max, '60000000000');
          assert.match(age, /^\d+$/);
          assert(BigInt(age) < 1000000000n);
          Object.assign(rows.at(-1), { max, age });
        }
      }
    } finally { await service.stop(); }
    const calls = Array.from(service.logs.stdout.matchAll(/module="fastly_cache" function="(\w+)"\}: result=(.*)/g), m => {
      if (!['get_hits', 'get_stale_while_revalidate_ns'].includes(m[1])) assert.match(m[2], /^Ok\(/);
      return m[1];
    });
    const lookup = ['transaction_lookup_async', 'cache_busy_handle_wait', 'get_state'];
    assert.deepEqual(calls, [...lookup, 'transaction_insert', 'close',
      ...lookup, ...getters.split(' '), 'transaction_update', 'close',
      ...lookup, ...getters.split(' '), 'get_length', 'get_body', 'close']);
    local.results[guest] = { rows, calls };
  }
  fs.writeFileSync(join(output, 'refresh.json'), JSON.stringify({ wasm, cases, local }, null, 2) + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

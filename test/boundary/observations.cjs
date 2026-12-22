'use strict';
// Runs in the verified consumer. The same Wasm serves the ABI and local tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hash } = require('node:crypto');
const { join } = require('node:path');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const check = require('./host.cjs');

const output = process.argv[2];
const wasmFile = join(output, 'observed', 'main.wasm');
const wasm = fs.readFileSync(wasmFile);
const cases = [];
const owner = 'start select acquire state';
const fill = owner + ' insert write publish close';
const hit = owner + ' length body readerClose close';
const phone = ['DEN', 'US-West', 'fill-1', 'US', 'CO', 'true', 'false', 'false'];
const tablet = ['NRT', 'Asia', 'reader-2', 'JP', '01', 'false', 'true', 'unknown'];
const unknown = Array(8).fill('unknown');
const names = ['cache', 'pop', 'region', 'trace-id', 'country', 'subdivision', 'mobile', 'tablet', 'bot'];
const spoof = names.map(name => ['x-pulse-' + name, 'untrusted']);

function expectedLine(outcome, [pop, region, trace, country, subdivision, mobile, pad, bot]) {
  return 'cache.read.v1 outcome=' + outcome + ' pop=' + pop + ' region=' + region + ' trace=' + trace +
    ' country=' + country + ' subdivision=' + subdivision + ' mobile=' + mobile + ' tablet=' + pad + ' bot=' + bot;
}

function headers(pairs, expected) {
  assert.deepEqual(pairs.filter(([k]) => k === 'cache-control'), [['cache-control', 'private, no-store']]);
  const actual = pairs.filter(([k]) => k.startsWith('x-pulse-')).sort();
  assert.deepEqual(actual, expected ? names.map((k, i) => ['x-pulse-' + k, expected[i]]).sort() : []);
}

function replay(name, events, outcome, input = {}) {
  const { mode = 'headers', status = 200, denied, revoke, unavailable, ...test } = input;
  const peer = unavailable ? unknown : test.hit ? tablet : phone;
  const enabled = (mode === 'headers' || mode === 'log') && !denied && !revoke;
  const config = { published: denied ? 'r2' : 'r1' };
  if (mode !== null) config.cache_observation = mode;
  const agent = 'fixture-agent-private';
  let reads = 0;
  const timeline = [];
  const origin = {
    options: {
      configStore: 'pulse_config', config,
      request: { path: '/fill', headers: [...spoof, ['user-agent', agent], ['x-forwarded-for', '192.0.2.20']] },
      environment: { FASTLY_POP: peer[0], FASTLY_REGION: peer[1], FASTLY_TRACE_ID: peer[2] },
      clientAddress: [192, 0, 2, 1],
      geoPayload: JSON.stringify({ country_code: peer[3], region: peer[4], city: 'private-city' }),
      devices: new Map([[agent, JSON.stringify({ device: test.hit
        ? { is_mobile: false, is_tablet: true } : { is_mobile: true, is_tablet: false, is_bot: false } })]]),
      ...(unavailable ? { environmentSizeStatus: 1, geoStatus: 1, deviceStatus: 1 } : {})
    },
    attach({ imports, readUtf8, view }) {
      const store = imports.fastly_config_store;
      const get = store.get;
      store.get = (h, p, n, out, ...args) => {
        const result = get(h, p, n, out, ...args);
        if (readUtf8(p, n) === 'published' && ++reads === 2 && revoke) view().setUint8(out + 1, 50); // r2
        return result;
      };
    },
    record(event) { timeline.push(event); },
    after(module, op) {
      if (['environ_sizes_get', 'downstream_client_ip_addr', 'header_value_get', 'lookup', 'fd_write'].includes(op)) {
        timeline.push(module + '.' + op);
      }
      return 0;
    },
    observe(result) {
      headers(result.response.headers, mode === 'headers' && status === 200 ? [outcome, ...peer] : null);
      const line = '[pulse:info] ' + expectedLine(outcome, peer) + '\n';
      assert.deepEqual(result.logs.map(log => log.message), enabled ? [line] : []);
    }
  };
  const body = { 200: 'Featured', 403: 'Denied', 409: 'Changed', 503: 'Unavailable' }[status];
  const row = check(wasm, { name, events, status, body, ticks: events ? 1000 : undefined, origin, ...test });
  assert.equal(reads, denied ? 1 : 2);
  // No peer data can be read until the claim is released and the cache handle closed.
  const sequence = events ? events.split(' ') : [];
  if (enabled) sequence.push('wasi_snapshot_preview1.environ_sizes_get',
    'fastly_http_downstream.downstream_client_ip_addr', 'fastly_geo.lookup',
    'fastly_http_req.header_value_get', 'fastly_device_detection.lookup', 'wasi_snapshot_preview1.fd_write');
  assert.deepEqual(timeline, sequence, name);
  cases.push({ name, status, outcome, events: row.events, published: row.published });
}

replay('owner', fill, 'filled');
replay('delayed reader', hit, 'hit', { hit: true, wake: 755627800 });
replay('unavailable hints', hit, 'hit', { hit: true, unavailable: true });
replay('log only', hit, 'hit', { hit: true, mode: 'log' });
replay('off by default', fill, 'filled', { mode: null });
replay('unknown mode', hit, 'hit', { hit: true, mode: 'other' });
replay('denied', '', null, { denied: true, status: 403 });
replay('revoked owner', owner + ' cancel close', null, { revoke: true, status: 409 });
replay('revoked reader', hit, null, { hit: true, revoke: true, status: 409 });
replay('invalid hit', hit, 'invalid', { hit: true, hitText: 'Rejected', status: 503 });
replay('timeout', 'start select drop', 'timeout', { noReady: true, wake: 1000000000, status: 503 });
replay('skipped', '', 'skipped', { prior: 3750000000, status: 503 });
replay('uncertain write', fill, 'fill-error', { fail: 'publish', cleanup: true, status: 503 });

async function localReplay() {
  if (!process.env.PULSE_VICEROY_BIN) return { status: 'skipped' };
  const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct',
    viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  const manifestFile = join(output, 'observed', 'fastly.toml');
  const config = cli.renderFastlyLocalConfig({ name: 'cache-observations',
    configStores: { pulse_config: { published: 'r1', cache_observation: 'headers' } } });
  fs.writeFileSync(manifestFile, config + `
[local_server.geolocation]
use_default_loopback = false
format = "inline-toml"
[local_server.geolocation.addresses."127.0.0.1"]
country_code = "JP"
region = "01"
[local_server.device_detection]
format = "inline-toml"
[local_server.device_detection.user_agents."TestPhone"]
user_agent = {}
os = {}
device = { is_mobile = true, is_tablet = false, is_bot = false }
[local_server.device_detection.user_agents."TestTablet"]
user_agent = {}
os = {}
device = { is_mobile = false, is_tablet = true }
`);
  const service = await cli.startFastlyComputeServe({ launcher, packageRoot: join(output, 'observed'), manifestFile, wasmFile });
  const lines = [];
  try {
    for (const [agent, outcome, flags] of [
      ['TestPhone', 'filled', phone.slice(5)], ['TestTablet', 'hit', tablet.slice(5)],
      ['Unmapped', 'hit', unknown.slice(5)], ['TestPhone', 'hit', phone.slice(5)]
    ]) {
      const res = await fetch(service.baseUrl + '/fill', { signal: AbortSignal.timeout(10000),
        redirect: 'error', headers: [...spoof, ['user-agent', agent]] });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'Featured');
      const execution = ['pop', 'region', 'trace-id'].map(k => res.headers.get('x-pulse-' + k));
      for (const field of execution) assert(field && field !== 'untrusted' && field !== 'unknown');
      const peer = [...execution, 'JP', '01', ...flags];
      headers([...res.headers], [outcome, ...peer]);
      lines.push(expectedLine(outcome, peer));
    }
  } finally {
    await service.stop();
  }
  const actual = service.logs.stdout.split(/\r?\n/).filter(line => line.includes('cache.read.v1'));
  assert.deepEqual(actual, lines.map(line => '[pulse:info] ' + line));
  return { status: 'passed', version: launcher.inspection.version, requests: lines.length,
    sha256: hash('sha256', fs.readFileSync(launcher.inspection.binary)) };
}

localReplay().then(local => {
  fs.writeFileSync(join(output, 'observations.json'),
    JSON.stringify({ wasm: hash('sha256', wasm), cases, local }, null, 2) + '\n');
}).catch(error => { console.error(error); process.exitCode = 1; });

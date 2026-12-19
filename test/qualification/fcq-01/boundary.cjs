'use strict';

// Drive the compiled diagnostics against a controlled host clock. No wall
// times or cross-request offsets are used for the cutoff boundary tests.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { inspect } = require('./trace.cjs');
const ms = 1_000_000;

function sample(execute, wasm, build, test) {
  const key = 'fcq01:clock:site:tenant:html:p9001:slow:utf8';
  const headers = { 'x-winner': key, 'x-cache-mode': 'enabled', 'x-wait-policy': 'required' };
  const bytes = Buffer.from('edition·' + key + '·✓');
  let now = 0;
  const events = [];
  const { response } = execute(wasm, {
    request: { path: '/page' },
    fixtures: { 'https://origin.test/current': { headers }, 'https://origin.test/verify': { headers } },
    monotonicClock: () => ({ nanoseconds: BigInt(now) }),
    afterHostcall({ module, name }) {
      if (module === 'fastly_http_req' && name === 'uri_get') now += test.prior || 0;
    },
    attachReturningHost({ imports, view, writeU32, alloc, bodies }) {
      const io = imports.fastly_async_io;
      const { select, is_ready } = io;
      io.is_ready = (h, out) => {
        if (h !== 910) return is_ready(h, out);
        writeU32(out, 0);
        return 0;
      };
      io.select = (ptr, count, timeout, out) => {
        if (view().getInt32(ptr, true) !== 910) return select(ptr, count, timeout, out);
        events.push('select');
        assert.equal(timeout, test.ticks);
        now += test.wait;
        writeU32(out, 0);
        return 0;
      };
      imports.fastly_cache = {
        transaction_lookup_async(ptr, n, mask, opts, out) {
          events.push('lookup');
          now += test.lookup || 0;
          writeU32(out, 910);
          return 0;
        },
        close_busy() { events.push('drop'); return 0; },
        cache_busy_handle_wait(h, out) {
          events.push('transfer');
          now += test.block || 0;
          writeU32(out, 920);
          return 0;
        },
        get_state(h, out) { writeU32(out, 3); return 0; },
        get_length(h, out) { view().setBigUint64(out, BigInt(bytes.length), true); return 0; },
        get_body(h, mask, ptr, out) {
          const body = alloc('body');
          bodies.set(body, { bytes, writes: [], readOffset: 0, fixture: {} });
          writeU32(out, body);
          return 0;
        },
        close() { return 0; },
        transaction_cancel() { assert.fail('unexpected cancel'); },
        transaction_insert() { assert.fail('unexpected insert'); }
      };
    }
  });
  const receipt = Object.fromEntries(response.headers);
  const raw = receipt['x-fcq-01'];
  const label = receipt['x-result'];
  assert.equal(label, test.label);
  assert.equal(response.status, label === 'hit' ? 200 : 503);
  assert.deepEqual(events, test.events);
  const check = () => inspect(raw, { budget: build.budget, status: response.status, label });
  if (test.reject) assert.throws(check, /transfer crossed cutoff/);
  else check();
  return { build: build.id, name: test.name, events, label, raw, rejected: !!test.reject };
}

module.exports = function boundary(req, out, identity) {
  const { executeFastlyNativePlatformCapabilities } =
    req('./node_modules/@pulse-compute/provider-fastly/src/testing/native-platform-capabilities-host');
  return identity.builds.flatMap(build => {
    const wasm = readFileSync(join(out, build.id + '.wasm'));
    const transfer = ['lookup', 'select', 'transfer'];
    const drop = ['lookup', 'select', 'drop'];
    const reserve = (build.budget - 250) * ms;
    return [
      { name: 'before', ticks: 150, wait: 150 * ms - 1, label: 'hit', events: transfer },
      { name: 'at', ticks: 150, wait: 150 * ms, label: 'timeout', events: drop },
      { name: 'after', ticks: 150, wait: 151 * ms, label: 'timeout', events: drop },
      { name: 'host-overrun', ticks: 150, wait: 149 * ms, block: 2 * ms, label: 'hit', events: transfer, reject: true },
      { name: 'clamped', prior: reserve - 10 * ms, ticks: 10, wait: 10 * ms, label: 'timeout', events: drop },
      { name: 'exhausted', lookup: 150 * ms, label: 'timeout', events: ['lookup', 'drop'] },
      { name: 'fractional', lookup: 149 * ms + 1, label: 'skipped', events: ['lookup', 'drop'] },
      { name: 'no-room', prior: reserve, label: 'skipped', events: [] }
    ].map(test => sample(executeFastlyNativePlatformCapabilities, wasm, build, test));
  });
};

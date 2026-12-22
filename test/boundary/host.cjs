'use strict';
// Adapted from Pulse's Apache-2.0 wasm/test/support/bounded-cache-host.cjs.
// Only the host ABI and time are simulated. Each call instantiates real Wasm.
const assert = require('node:assert/strict');
const { executeFastlyNativePlatformCapabilities: execute } =
  require('./node_modules/@pulse-compute/provider-fastly/src/testing/native-platform-capabilities-host');

module.exports = function check(wasm, test) {
  const { path = '/fill', prior = 0, dispatch = 0, wake = 30000000 } = test;
  const events = [];
  let now = 0, trace, ticks, published, cancelAfterSend, clockFailed = false;
  let requestRead = false;
  let pending = false, acquired = false, owner = false, writer = false, body;
  function event(name) {
    events.push(name);
    if (name === test.block) now += test.delay;
    const status = Number(name === test.fail);
    test.origin?.record(name, now, status);
    return status;
  }
  const run = () => execute(wasm, {
    request: { path },
    fixtures: { 'https://origin.test/value': { body: 'Featured' } },
    ...test.origin?.options,
    ...test.location,
    monotonicClock() {
      const phase = events.at(-1) ?? (requestRead ? 'request' : 'initial');
      if (test.clockError === phase) {
        clockFailed = true;
        return { status: 1 };
      }
      return { nanoseconds: BigInt(now) };
    },
    afterHostcall({ module, name }) {
      if (module === 'fastly_http_req' && name === 'uri_get') {
        requestRead = true;
        now += prior;
      }
      if (test.origin) now += test.origin.after(module, name);
      if (module === 'fastly_http_req' && name === 'send_async') {
        if (!test.origin) assert(owner && acquired, 'backend await must run while holding the claim');
        else assert(!pending && owner === acquired);
        event('fetch');
      }
    },
    attachReturningHost(host) {
      const { imports, view, writeU32, readUtf8, alloc, bodies, bodyBytes } = host;
      trace = host.trace;
      test.origin?.attach(host, () => now);
      function consume(h) {
        assert.equal(h, 910);
        assert(pending);
        pending = false;
      }
      function transaction(h) {
        assert.equal(h, 920);
        assert(acquired);
      }
      imports.fastly_cache = {
        transaction_lookup_async(ptr, n, mask, opts, out) {
          const revision = test.revision ?? (test.window ? 'r2' : 'r1');
          assert.equal(readUtf8(ptr, n), 'pulse:ct1:site:global:home:public:highlight:' + revision + ':v1:utf8');
          assert.equal(mask, 0);
          assert(!pending && !acquired);
          pending = true;
          now += dispatch;
          writeU32(out, 910);
          return event('start');
        },
        close_busy(h) { consume(h); return event('drop'); },
        cache_busy_handle_wait(h, out) {
          consume(h);
          assert(!test.noReady);
          acquired = true;
          writeU32(out, 920);
          return event('acquire');
        },
        get_state(h, out) {
          transaction(h);
          const state = test.state ?? (test.hit ? 3 : test.bypass ? 0 : 8);
          owner = (state & 8) !== 0;
          writeU32(out, state);
          return event('state');
        },
        get_user_metadata(h, ptr, capacity, out) {
          transaction(h);
          assert.equal(capacity, 256);
          const { bytes = Buffer.alloc(0), status = 10, size = bytes.length } = test.metadata ?? {};
          assert(bytes.length <= capacity);
          new Uint8Array(view().buffer, ptr, capacity).set(bytes);
          writeU32(out, size);
          event('get_user_metadata');
          return status;
        },
        get_length(h, out) {
          transaction(h);
          assert(test.hit && !owner);
          view().setBigUint64(out, 8n, true);
          return event('length');
        },
        get_body(h, mask, ptr, out) {
          transaction(h);
          assert(test.hit && !owner);
          body = alloc('body');
          bodies.set(body, { bytes: Buffer.from(test.hitText ?? 'Featured'), writes: [], readOffset: 0, fixture: {} });
          writeU32(out, body);
          return event('body');
        },
        transaction_cancel(h) {
          transaction(h);
          assert(owner);
          owner = false;
          cancelAfterSend = trace.some(t => t.name === 'send_downstream');
          return event('cancel');
        },
        transaction_update(h, mask, ptr) {
          transaction(h);
          assert(owner && (test.state & 9) === 9);
          assert.equal(mask, 152);
          assert.equal(view().getBigUint64(ptr, true), 60000000000n);
          assert.equal(view().getBigUint64(ptr + 24, true), 0n);
          assert.equal(view().getBigUint64(ptr + 32, true), 30000000000n);
          assert.equal(readUtf8(view().getUint32(ptr + 56, true),
            view().getUint32(ptr + 60, true)), 'v1:r1:original');
          owner = false;
          return event('update');
        },
        transaction_insert(h, mask, ptr, out) {
          transaction(h);
          assert(owner);
          assert.equal(mask, test.record ? 208 : test.window ? 80 : 64);
          if (test.record) {
            const data = view();
            const offset = data.getUint32(ptr + 56, true);
            const size = data.getUint32(ptr + 60, true);
            assert.equal(data.getBigUint64(ptr + 32, true), test.swr);
            assert.equal(size, test.record.length);
            assert(size <= 256);
            assert.deepEqual(Buffer.from(data.buffer, offset, size), test.record);
          }
          if (test.window) assert.equal(view().getBigUint64(ptr + 32, true), 120000000000n);
          assert.equal(view().getBigUint64(ptr, true), test.ttl ?? 30000000000n);
          owner = false;
          if (event('insert')) return 1;
          writer = true;
          body = alloc('body');
          bodies.set(body, { bytes: Buffer.alloc(0), writes: [], readOffset: 0, fixture: {} });
          writeU32(out, body);
          return 0;
        },
        close(h) {
          transaction(h);
          assert(!owner && body === undefined);
          acquired = false;
          return event('close');
        }
      };
      if (test.freshness) {
        for (const [name, value] of Object.entries(test.freshness)) {
          imports.fastly_cache[name] = (h, out) => {
            transaction(h);
            // Poison a failed getter's output to catch accidental reuse.
            view().setBigUint64(out, typeof value === 'bigint' ? value : 0xffffffffffffffffn, true);
            event(name);
            return typeof value === 'bigint' ? 0 : value;
          };
        }
      }
      const select = imports.fastly_async_io.select;
      imports.fastly_async_io.select = (ptr, count, timeout, out) => {
        if (view().getInt32(ptr, true) !== 910) return select(ptr, count, timeout, out);
        assert(pending && !acquired);
        assert.equal(count, 1);
        assert.equal(ticks, undefined, 'wait renewed');
        assert(timeout > 0, 'zero would block indefinitely');
        ticks = timeout;
        now += wake;
        writeU32(out, test.noReady ? -1 : 0);
        return event('select');
      };
      const io = imports.fastly_http_body;
      const { write, close, abandon } = io;
      io.write = (h, ...args) => {
        if (h !== body) return write(h, ...args);
        assert(writer);
        return event('write') || write(h, ...args);
      };
      io.close = h => {
        if (h !== body) return close(h);
        if (writer) published = bodyBytes(h).toString();
        // A writer can commit the bytes and still report failure to its caller.
        const status = event(writer ? 'publish' : 'readerClose');
        body = undefined;
        writer = false;
        assert.equal(close(h), 0);
        return status;
      };
      io.abandon = h => {
        if (h !== body) return abandon(h);
        assert(writer);
        writer = false;
        body = undefined;
        event('abandon');
        return abandon(h);
      };
    }
  });

  const row = { name: test.name, guest: test.guest, path, prior, dispatch, wake,
    block: test.block, delay: test.delay, fail: test.fail, hit: test.hit, noReady: test.noReady };
  if (test.trap) {
    assert.throws(run, WebAssembly.RuntimeError);
    assert(acquired && owner && !pending && !writer);
    row.trapWithOwner = true;
  } else if (test.guard) {
    assert.throws(run, e => e.detail?.lastError === 1007 && e.detail.errorStage === test.guard);
    assert.deepEqual(trace.filter(t => t.name === 'status_set').map(t => t.status), [500]);
    row.guard = test.guard;
    row.status = 500;
  } else {
    const result = run();
    const x = result.instance.exports;
    row.status = result.response.status;
    row.body = result.response.body;
    if (test.freshness) row.headers = result.response.headers;
    row.fetches = result.outboundRequests.length;
    row.expired = x.pulse_fastly_request_expired();
    row.cleanupFailed = x.pulse_fastly_returning_cleanup_failed();
    if (test.origin) test.origin.observe(result, events, ticks);
    assert.deepEqual([row.status, row.body], [test.status ?? 200, test.body]);
    assert.equal(row.fetches, test.fetches ?? 0);
    assert.equal(row.expired, Number(test.status === 504));
    assert.equal(row.cleanupFailed, Number(!!test.cleanup));
    if (test.guest === 'probe') {
      const count = x.pulse_fastly_jwt_schema_calls();
      assert.equal(count, 256 + test.lookups + 16 * test.mutations + (test.witness ? 4096 : 0));
      if (test.witness) row.rejected = test.witness;
      row.closed = true;
      row.lookupDeliveries = count % 16;
      row.mutationDeliveries = (count >> 4) & 15;
    }
    assert.equal(x.pulse_set_effect_result(0, 1), 0);
    assert.equal(x.pulse_resume(), -2);
  }
  if (!test.trap) assert(!pending && !acquired && !owner && !writer, events.join(' '));
  assert.equal(events.join(' '), test.events);
  if (test.events.includes('cancel')) assert.equal(cancelAfterSend, false);
  assert.equal(clockFailed, !!test.clockError);
  assert.equal(ticks, test.ticks);
  assert.equal(published, test.events.includes('publish') ? (test.value ?? 'Featured') : undefined);
  const sends = trace.filter(t => t.name === 'send_downstream').length;
  assert.equal(sends, test.trap ? 0 : 1);
  return { ...row, events, ticks, elapsed: now, clockError: test.clockError, clockFailed,
    cancelAfterSend, published, sends };
};

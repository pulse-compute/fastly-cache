'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');

// Parse the local engine's request-scoped ABI trace. Sequence numbers are
// stdout line numbers in a single process. The owner's backend can also
// select, so only count a cache select before acquisition or waiter release.
function snapshot(service) {
  const lines = service.logs.stdout.split('\n');
  lines.pop(); // keep a partial line for the next snapshot
  const ids = new Map();
  const requests = new Map();
  for (const [i, line] of lines.entries()) {
    const match = line.match(/^(\S+) .*?request\{id=(\d+)\}:(.*)$/);
    if (!match) continue;
    const [, time, id, detail] = match;
    const started = detail.match(/handling request GET (\S+)/);
    if (started) {
      const path = new URL(started[1]).pathname;
      assert(!requests.has(path), 'duplicate request ' + path);
      const row = { path, id, calls: [] };
      requests.set(path, row);
      ids.set(id, row);
    }
    const row = ids.get(id);
    if (!row) continue;
    if (detail.includes('request completed in ')) row.done = true;
    const abi = detail.match(/wiggle abi\{module="([^"]+)" function="([^"]+)"\}: (.*)$/);
    if (!abi) continue;
    const [, module, op, args] = abi;
    const seq = i + 1;
    if (module === 'fastly_async_io' && op === 'select') {
      if (row.calls.includes('cache_busy_handle_wait') || row.calls.includes('close_busy')) continue;
      if (args.startsWith('result=')) {
        assert(row.wait && !row.wait.end);
        row.wait.end = { seq, time, result: args.slice(7) };
      } else {
        assert(!row.wait, 'renewed cache wait');
        const ticks = Number(args.match(/timeout_ms=(\d+)/)?.[1]);
        assert(ticks > 0 && ticks <= 150, 'cache wait outside the package cap');
        row.wait = { seq, time, ticks };
        row.calls.push('select');
      }
    }
    if (module !== 'fastly_cache' && !(module === 'fastly_http_resp' && op === 'send_downstream')) continue;
    if (!args.startsWith('result=')) continue;
    assert.match(args, /^result=Ok\(/, row.path + ' ' + op);
    row.calls.push(op);
    if (op === 'get_state') row.state = args.slice(7);
    if (op === 'transaction_insert' || op === 'transaction_cancel') row.mutation = { seq, time, op };
  }
  return { lines: lines.length, requests };
}

async function observe(service, ready) {
  const signal = AbortSignal.timeout(4000);
  for (;;) {
    const trace = snapshot(service);
    if (ready(trace.requests)) return trace;
    try { await once(service.child.stdout, 'data', { signal }); }
    catch (cause) {
      throw new Error('Missing Viceroy request or ABI trace. Check the engine version and trace format.', { cause });
    }
  }
}

const start = 'transaction_lookup_async select ';
const acquired = start + 'cache_busy_handle_wait get_state ';
const paths = {
  skipped: 'send_downstream',
  timeout: start + 'close_busy send_downstream',
  filled: acquired + 'transaction_insert close send_downstream',
  hit: acquired + 'get_length get_body close send_downstream',
  cancelled: acquired + 'transaction_cancel close send_downstream',
  disposed: acquired + 'send_downstream transaction_cancel close'
};

function verify(row, expected) {
  const calls = row.calls.join(' ');
  const kind = Object.keys(paths).find(k => paths[k] === calls);
  assert(kind, row.path + ' unexpected cache sequence ' + calls);
  assert(expected.includes(kind), row.path + ' observed ' + kind + ', expected ' + expected);
  if (kind !== 'skipped') {
    assert.equal(row.wait.end.result, kind === 'timeout' ? 'Ok(4294967295)' : 'Ok(0)');
  }
  if (kind === 'hit') assert.equal(row.state, 'Ok(CacheLookupState(FOUND | USABLE))');
  else if (kind === 'timeout' || kind === 'skipped') assert.equal(row.state, undefined);
  else assert.equal(row.state, 'Ok(CacheLookupState(MUST_INSERT_OR_UPDATE))');
  return kind;
}
module.exports = { observe, verify };

'use strict';

// Parse before the launcher's rolling log truncates. Retain only operational
// fields, never access headers, payloads, raw handles or guest addresses.
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');

function stream(child, state) {
  const ids = new Map();
  let seq = 0;
  createInterface({ input: child.stderr }).on('line', line => {
    const trap = line.match(/request\{id=(\d+)\}: WebAssembly trapped:/);
    if (trap) state.engine.push({ trap: Number(trap[1]) });
    else if (line.includes('wasm `unreachable` instruction executed')) state.engine.push('unreachable');
    else if (line.includes('panicked at src/sandbox/downstream.rs:')) state.engine.push('downstream-panic');
    else if (line.includes('response receiver is open:')) state.engine.push('receiver-gone');
    else if (/panicked at| ERROR /.test(line)) state.engine.push('other-error');
  });
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      seq++;
      const match = line.match(/^(\S+) .*?request\{id=(\d+)\}:(.*)$/);
      if (!match) return;
      const [, , id, details] = match;
      const start = details.match(/handling request GET (\S+)/);
      if (start) {
        const key = new URL(start[1]).searchParams.get('case');
        assert(key && /^t\d+-[a-z]+$/.test(key) && !state.rows[key] && !ids.has(id));
        state.rows[key] = { id: Number(id), start: seq, calls: [] };
        ids.set(id, state.rows[key]);
      }
      const row = ids.get(id);
      if (!row) return;
      if (details.includes('request completed in ')) row.done = seq;
      const abi = details.match(/wiggle abi\{module="([^"]+)" function="([^"]+)"\}: (.*)$/);
      if (!abi) return;
      const [, mod, op, args] = abi;
      if (!(mod === 'fastly_cache' || (mod === 'fastly_http_resp' && ['send_downstream', 'status_set'].includes(op)) ||
        (mod === 'fastly_async_io' && ['is_ready', 'select'].includes(op)))) return;
      if (args.startsWith('result=')) {
        const call = row.calls.at(-1);
        assert(call && call.op === op && !call.end, 'unpaired ABI result');
        call.end = seq;
        call.ok = args.startsWith('result=Ok(');
        if (op === 'get_state') call.state = args.includes('MUST_INSERT_OR_UPDATE') ? 'owner' :
          args.includes('FOUND | USABLE') ? 'hit' : 'other';
        if (op === 'is_ready' || op === 'select') call.result = Number(args.match(/Ok\((\d+)\)/)?.[1]);
      } else {
        const call = { op, start: seq };
        if (op === 'status_set') call.status = Number(args.match(/status=(\d+)/)?.[1]);
        if (op === 'select') call.ticks = Number(args.match(/timeout_ms=(\d+)/)?.[1]);
        row.calls.push(call);
      }
    } catch (error) { state.error ??= error; }
  });
}

function checkpoint(state) {
  const rows = Object.values(state.rows);
  return { origin: state.origin, requests: rows.filter(r => !r.done).length,
    calls: rows.flatMap(r => r.calls).filter(c => !c.end).length };
}
module.exports = { stream, checkpoint };

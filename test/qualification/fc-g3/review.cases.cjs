'use strict';

const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { PassThrough } = require('node:stream');
const { instrument, hash } = require('./build.cjs');
const { checkTrial, protocolHash, review } = require('./review.cjs');
const { stream, checkpoint } = require('./trace.cjs');
const { tools, evidence } = require('../fc-g1/pins.json');
const { candidate } = require('../fcq-00/freeze.json');
const plan = require('./protocol.json');
const pins = require('./pins.json');

test('FC-G3 fixes the protocol, parent probes and separate diagnostic hashes', () => {
  assert.equal(hash(join(__dirname, 'protocol.json')), protocolHash);
  assert.deepEqual(pins.map(p => p.budget), plan.budgetsMs);
  assert.equal(plan.bursts * plan.budgetsMs.length * plan.scenarios.length, 60);
  for (const pin of pins) {
    const original = candidate.versions[pin.budget];
    assert.equal(pin.probe, original.probe);
    assert.equal(pin.parent, original.probeSource);
    assert.notEqual(pin.diagnostic, pin.probe);
    assert.notEqual(pin.source, pin.parent);
  }
  assert.throws(() => instrument(''), /changed probe site/);
  const empty = { protocol: protocolHash, input: evidence.indexSha256, viceroy: tools.viceroySha256,
    scored: false, disposal: 'unknown', trials: [] };
  assert.throws(() => review(empty), /missing trial/);
  assert.throws(() => review({ ...empty, disposal: 'released' }));
  assert.throws(() => review({ ...empty, scored: true }));
});

test('FC-G3 preserves an unmatched send across a subsequent successful request', () => {
  const child = { stdout: new PassThrough(), stderr: new PassThrough() };
  const state = { rows: {}, engine: [], origin: 0 };
  stream(child, state);
  const line = (id, detail) => child.stdout.write('T TRACE request{id=' + id + '}:' + detail + '\n');
  const send = 'wiggle abi{module="fastly_http_resp" function="send_downstream"}: ';
  for (const id of [0, 1]) {
    line(id, ' handling request GET http://127.0.0.1/page?case=t' + id + '-owner');
    line(id, send + 'h=ResponseHandle(1)');
  }
  child.stderr.end("thread panicked at src/sandbox/downstream.rs:72:14:\nresponse receiver is open: ()\n");
  line(1, send + 'result=Ok(())');
  line(1, ' request completed in 5ms');
  child.stdout.end();
  assert.ifError(state.error);
  assert.deepEqual(state.engine, ['downstream-panic', 'receiver-gone']);
  assert.deepEqual(checkpoint(state), { requests: 1, calls: 1, origin: 0 });
});

// Compact synthetic owner trap. The sibling takes the miss and independently
// publishes. A successful later check cannot establish how the owner was disposed.
function fixture() {
  const responses = {}, abi = {};
  const events = ('owner:current value owner:verify sibling:current sibling:pending release owner:allow ' +
    'owner:response value sibling:verify sibling:allow sibling:response check:current check:verify ' +
    'check:allow check:response warm:current warm:verify warm:allow warm:response denied:current ' +
    'denied:deny denied:response observe end').split(' ').map((name, i) => ({ name, ns: i * 1e6 }));
  events.at(-1).ns += plan.observationMs * 1e6;
  const seq = (role, id, ops, status) => {
    const calls = ops.split(' ').map((op, i) => {
      const call = { op, start: 2 * i + 1, end: 2 * i + 2, ok: true };
      if (op === 'get_state') call.state = id < 2 ? 'owner' : 'hit';
      if (op === 'status_set') call.status = status;
      if (op === 'is_ready') call.result = Number(role !== 'sibling');
      if (op === 'select') Object.assign(call, { ticks: 149, result: 0 });
      return call;
    });
    abi[role] = { id, calls, start: 0, done: 100 };
  };
  const prefix = 'transaction_lookup_async is_ready select ';
  const send = 'status_set send_downstream';
  seq('owner', 0, prefix + 'cache_busy_handle_wait get_state');
  responses.owner = { status: 500, result: null, body: 'engine-error', validator: false, wait: null, phases: null };
  for (const [i, role] of ['sibling', 'check', 'warm'].entries()) {
    const fill = i === 0;
    seq(role, i + 1, prefix + (fill ? 'select ' : '') + 'cache_busy_handle_wait get_state ' +
      (fill ? 'transaction_insert' : 'get_length get_body') + ' close ' + send, 200);
    responses[role] = { status: 200, result: fill ? 'filled' : 'hit', body: 'exact', validator: false,
      wait: [2, 3, +!fill, 4, 149, 5, 6, 2, 7, 8, 20, +fill, 0],
      phases: fill ? [0, 1, 9, 10, 11, 12, 13, 14, 15] : [0, 1, -1, -1, -1, 12, 13, -1, -1] };
  }
  seq('denied', 4, send, 403);
  responses.denied = { status: 403, result: null, body: 'denied', validator: false,
    wait: [-1, -1, -1, -1, 0, -1, -1, 0, -1, -1, 21, 0, 0], phases: [0, 1, ...Array(7).fill(-1)] };
  return { scenario: 'owner-trap', events, abi, responses, engine: [{ trap: 0 }, 'unreachable'] };
}

function reject(change, reason) {
  const row = fixture();
  change(row);
  assert.throws(() => checkTrial(row, 1000), reason);
}

test('FC-G3 counts abandoned guest claims separately from a successful sibling refill', () => {
  const r = checkTrial(fixture(), 1000);
  assert.equal(r.acquiredWithoutClose, 1);
  assert.equal(r.inserts, 1);
  assert.equal(r.reads, 2);
  assert.equal(r.sibling, 'filled');
  assert.equal(r.warm, 'hit');
  reject(t => { t.engine = []; });
  reject(t => { t.responses.sibling.wait[11] = 0; });
  reject(t => { t.events.at(-1).ns -= 2e6; }, /short observation/);
  reject(t => { t.responses.denied.body = 'exact'; });
  reject(t => { t.responses.warm.wait[12] = 1; }, /cleanup/);
});

test('FC-G3 rejects late transfers, duplicate writes and post-trap sends', () => {
  reject(t => {
    t.responses.sibling.wait.splice(6, 5, 151e6, 2, 152e6, 153e6, 160e6);
  }, /late transfer/);
  for (const op of ['send_downstream', 'transaction_insert', 'transaction_cancel']) {
    reject(t => t.abi.owner.calls.push({ op }), /operation or replay/);
    reject(t => t.abi.sibling.calls.push({ op }), /operation or replay/);
  }
});

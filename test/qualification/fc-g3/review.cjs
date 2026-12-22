'use strict';

const protocolHash = '00955e11182d6bd0c0357861285cb8281ad9433458c63c5e7e2c5c034aa3c7d9';
function spec(scenario) {
  const follower = scenario.startsWith('follower-') || scenario === 'failed-drop';
  const disconnect = scenario.endsWith('-disconnect');
  return { direct: scenario.startsWith('direct-'), follower, disconnect, target: follower ? 'waiter' : 'owner',
    variant: disconnect || scenario === 'cancel' ? 'probe' : 'diagnostic' };
}

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { hash } = require('./build.cjs');
const plan = require('./protocol.json');
const pins = require('./pins.json');
const { candidate } = require('../fcq-00/freeze.json');
const g1 = require('../fc-g1/pins.json');
const ms = 1e6;
const pending = 'transaction_lookup_async is_ready';
const acquired = pending + ' cache_busy_handle_wait get_state';
const paths = {
  direct: '', denied: '', 'direct-trap': '', 'owner-trap': acquired,
  'follower-trap': pending, 'failed-drop': pending, 'failed-close': acquired + ' transaction_cancel',
  cancel: acquired + ' transaction_cancel close', fill: acquired + ' transaction_insert close',
  hit: acquired + ' get_length get_body close'
};

function order(...times) {
  assert(times.every((n, i) => Number.isSafeInteger(n) && n >= 0 && (!i || n >= times[i - 1])),
    'missing or reversed time');
}

function expected(scenario, role) {
  const { direct, target } = spec(scenario);
  if (role === 'denied') return ['denied', 403, null];
  if (role === target) {
    if (scenario.endsWith('-trap')) return [scenario, 500, null];
    if (['cancel', 'failed-close'].includes(scenario)) return [scenario, 403, null];
    if (scenario === 'lost-publish-ack') return ['fill', 503, null];
    if (scenario === 'failed-drop') return ['failed-drop', 503, null];
    if (scenario === 'follower-disconnect') return ['hit', 403, null];
  }
  if (direct) return ['direct', 200, 'bypass'];
  if (role === 'owner' || (role === 'sibling' && ['cancel', 'failed-close', 'owner-trap'].includes(scenario))) {
    return ['fill', 200, 'filled'];
  }
  return ['hit', 200, 'hit'];
}

function checkRequest(row, role, budget) {
  const { scenario } = row;
  const { disconnect, target } = spec(scenario);
  const [kind, status, result] = expected(scenario, role);
  const trap = status === 500;
  const detached = disconnect && role === target;
  const { start, calls, done } = row.abi[role];
  const r = row.responses[role];
  const sequence = calls.filter(c => c.op !== 'select').map(c => c.op);
  const expectedCalls = [paths[kind], trap ? '' : 'status_set send_downstream'].filter(Boolean).join(' ');
  assert.equal(sequence.join(' '), expectedCalls, role + ' unexpected operation or replay');
  let last = start;
  for (const call of calls) {
    assert(call.start > last, 'overlapping or reordered host calls');
    if (call.end == null) {
      assert(detached && call.op === 'send_downstream', 'unfinished call');
    } else {
      assert(call.ok && call.end > call.start, 'failed host call');
      last = call.end;
    }
  }
  if (!detached) assert(done > last, 'missing request completion');
  if (!trap) assert.equal(calls.at(-2).status, status, role + ' guest response status');
  const state = calls.find(c => c.op === 'get_state');
  if (state) assert.equal(state.state, kind === 'hit' ? 'hit' : 'owner');

  const ready = calls.find(c => c.op === 'is_ready');
  const marked = role === 'sibling' || role === 'waiter';
  let select;
  if (ready) {
    if (marked) assert.equal(ready.result, 0, role + ' never pending');
    const waits = calls.filter(c => c.op === 'select' && c.start > ready.end &&
      c.start < (calls.find(x => x.op === 'cache_busy_handle_wait')?.start ?? Infinity));
    assert.equal(waits.length, kind === 'follower-trap' ? 1 : marked ? 2 : 1, 'renewed or missing wait');
    assert(waits.every(c => c.ticks > 0 && c.ticks <= candidate.wait.capMs));
    if (marked) assert.equal(waits[0].result, 0, 'pending marker not acknowledged');
    select = waits.at(-1);
    assert.equal(select.result, kind === 'failed-drop' ? 4294967295 : 0, 'incorrect select disposition');
  }
  if (detached) {
    assert.deepEqual(r, { disconnected: true });
    return;
  }
  assert.deepEqual([r.status, r.result, r.validator], [status, result, false], role + ' receipt');
  assert.equal(r.body, ({ 200: 'exact', 403: 'denied', 500: 'engine-error', 503: 'failed' })[status]);
  if (trap) {
    assert.deepEqual([r.wait, r.phases], [null, null]);
    return;
  }
  assert(r.wait.length === 13 && r.phases.length === 9 && [...r.wait, ...r.phases].every(Number.isSafeInteger));
  const [dispatch, observed, initial, enter, ticks, wake, release, action, settled, delivered, handoff, ack, failed] = r.wait;
  const [begin, admitted, value, headers, body, verify, verified, insert, closed] = r.phases;
  const fault = role === target && ['failed-close', 'failed-drop', 'lost-publish-ack'].includes(scenario);
  assert.equal(failed, Number(fault), 'cleanup signal');
  assert(handoff < budget * ms, 'late send');
  order(begin, admitted, handoff);
  if (ready) {
    const cutoff = Math.min(dispatch + candidate.wait.capMs * ms, (budget - candidate.wait.reserveMs) * ms);
    order(admitted, dispatch, observed, enter, wake, release, settled, delivered, handoff);
    assert.deepEqual([initial, ack, ticks], [ready.result, Number(marked), select.ticks]);
    assert.equal(ticks, Math.floor((cutoff - enter) / ms), 'renewed wait grant');
    assert.equal(action, kind === 'failed-drop' ? 1 : 2);
    if (action === 2) assert(release < cutoff, 'late transfer');
  } else assert.deepEqual(r.wait.slice(0, 10), [-1, -1, -1, -1, 0, -1, -1, 0, -1, -1]);
  if (kind === 'denied' || kind === 'failed-drop') assert.deepEqual(r.phases.slice(2), Array(7).fill(-1));
  else {
    const from = ready ? delivered : admitted;
    if (kind === 'hit') {
      assert.deepEqual([value, headers, body], [-1, -1, -1]);
      order(from, verify, verified, handoff);
    } else order(from, value, headers, body, verify, verified, handoff);
    if (kind === 'fill') order(verified, insert, closed, handoff);
    else assert.deepEqual([insert, closed], [-1, -1], 'non-owner publication');
  }
}

function checkTrial(row, budget) {
  const { scenario, events, abi, responses } = row;
  const { direct, target, disconnect, follower } = spec(scenario);
  const trap = scenario.endsWith('-trap');
  const roles = ['owner', 'sibling', 'check', 'warm', 'denied'];
  if (follower) roles.push('waiter');
  assert.deepEqual(Object.keys(abi).sort(), roles.sort());
  assert.deepEqual(Object.keys(responses).sort(), roles);
  for (const role of roles) checkRequest(row, role, budget);
  const panicked = row.engine.includes('downstream-panic');
  if (trap) assert.deepEqual(row.engine, [{ trap: abi[target].id }, 'unreachable']);
  else if (panicked) {
    assert(disconnect);
    assert.deepEqual(row.engine, ['downstream-panic', 'receiver-gone']);
  } else assert.deepEqual(row.engine, []);

  order(...events.map(e => e.ns));
  const stamps = new Map(), seen = new Set();
  let reads = 0;
  for (const { name, ns } of events) {
    if (name === 'value') { reads++; continue; }
    assert(!stamps.has(name), 'duplicate ' + name);
    stamps.set(name, ns);
  }
  const time = name => {
    assert(stamps.has(name), 'missing ' + name);
    seen.add(name);
    return stamps.get(name);
  };
  const before = (...names) => order(...names.map(time));
  const marker = direct ? 'sibling:verify' : 'sibling:pending';
  before('owner:current', 'owner:verify', 'sibling:current', marker, 'release');
  if (follower) {
    before('owner:verify', 'waiter:current', 'waiter:pending', 'waiter:ack', 'release');
    if (scenario === 'failed-drop') before('waiter:ack', 'waiter:response', 'sibling:current');
    else before('waiter:pending', marker, 'waiter:ack');
    if (scenario === 'follower-trap') before('waiter:ack', 'waiter:response', 'release');
    if (disconnect) before('waiter:ack', 'release', 'waiter:verify', 'waiter:deny');
  }
  if (disconnect) {
    const event = target + ':disconnect';
    before(marker, event, follower ? 'waiter:ack' : 'release');
    assert(time('release') - time(event) >= plan.disconnectSettleMs * ms);
  }
  const decision = ['cancel', 'failed-close'].includes(scenario) ? 'owner:deny' : 'owner:allow';
  before('release', decision, 'check:current');
  if (!disconnect || follower) before(decision, 'owner:response', 'check:current');
  if (!direct) before(decision, 'sibling:verify');
  before('sibling:verify', 'sibling:allow', 'sibling:response', 'check:current',
    'check:verify', 'check:allow', 'check:response', 'warm:current', 'warm:verify', 'warm:allow',
    'warm:response', 'denied:current', 'denied:deny', 'denied:response', 'observe', 'end');
  assert.equal(seen.size, stamps.size, 'unaccounted origin operation');
  assert(time('end') - time('observe') >= plan.observationMs * ms, 'short observation');
  const refill = responses.sibling.result === 'filled';
  assert.equal(reads, direct ? 4 : refill ? 2 : 1, 'duplicate or missing result GET');
  const calls = Object.values(abi).flatMap(a => a.calls);
  const count = op => calls.filter(c => c.op === op).length;
  assert.equal(count('transaction_insert'), direct ? 0 : 1, 'duplicate publication');
  const afterRelease = name => (time(name) - time('release')) / ms;
  const pendingWithoutRelease = count('transaction_lookup_async') - count('cache_busy_handle_wait') - count('close_busy');
  const acquiredWithoutClose = count('cache_busy_handle_wait') - count('close');
  return { id: row.id, budget, scenario, burst: row.burst, reads, inserts: count('transaction_insert'),
    pendingWithoutRelease, acquiredWithoutClose,
    cancels: count('transaction_cancel'), sends: count('send_downstream'), panicked,
    sibling: responses.sibling.result, siblingMs: afterRelease('sibling:response'),
    firstRefillMs: refill ? afterRelease('sibling:response') : null,
    sameKey: responses.check.result, sameKeyMs: afterRelease('check:response'), warm: responses.warm.result,
    detachedGuestStatus: disconnect ? abi[target].calls.at(-2).status : null,
    outstanding: row.outstanding };
}

function review(report) {
  assert.equal(hash(join(__dirname, 'protocol.json')), protocolHash, 'protocol drift');
  assert.equal(report.protocol, protocolHash);
  assert.equal(report.input, g1.evidence.indexSha256);
  assert.equal(report.viceroy, g1.tools.viceroySha256);
  assert.equal(report.scored, false);
  assert.equal(report.disposal, 'unknown');
  assert.equal(report.failure, undefined);
  const keys = new Set(), rows = [], reasons = new Set();
  for (const pin of pins) for (const variant of ['probe', 'diagnostic']) {
    const ids = new Set();
    let calls = 0, requests = 0;
    for (let burst = 1; burst <= plan.bursts; burst++) for (const scenario of plan.scenarios) {
      if (spec(scenario).variant !== variant) continue;
      const row = report.trials[rows.length];
      assert(row, 'missing trial');
      assert.deepEqual([row.id, row.wasm, row.burst, row.scenario],
        ['t' + rows.length, pin[variant], burst, scenario], 'schedule mismatch');
      assert(/^[0-9a-f]{64}$/.test(row.key) && !keys.has(row.key), 'invalid or reused key');
      keys.add(row.key);
      const result = checkTrial(row, pin.budget);
      for (const a of Object.values(row.abi)) {
        assert(!ids.has(a.id), 'reused request');
        ids.add(a.id);
        if (!a.done) requests++;
        calls += a.calls.filter(c => !c.end).length;
      }
      const o = row.outstanding;
      assert.deepEqual([o.requests, o.calls], [requests, calls], 'unmatched trace accounting');
      assert(Number.isSafeInteger(o.origin) && o.origin >= 0);
      if (result.panicked) reasons.add('engine panic');
      if (o.requests > plan.maxOutstandingRequests || o.calls > plan.maxOutstandingCalls ||
        o.origin > plan.maxOutstandingOrigin) reasons.add('outstanding or unconfirmed completion');
      rows.push(result);
    }
  }
  assert.equal(report.trials.length, rows.length);
  // This engine exposes no per-invocation resource reclamation receipt.
  // A complete replay cannot by itself qualify interrupted disposal.
  if (report.disposal === 'unknown') reasons.add('host disposal unobserved');
  return { scored: false, status: reasons.size ? 'hold' : 'observed', reasons: [...reasons], rows };
}

if (require.main === module) {
  assert.equal(process.argv.length, 3, 'Usage: node review.cjs LOCAL_JSON');
  const verdict = review(JSON.parse(fs.readFileSync(process.argv[2])));
  console.log(JSON.stringify(verdict, null, 2));
  if (verdict.status === 'hold') process.exitCode = 2;
}
module.exports = { protocolHash, spec, checkTrial, review };

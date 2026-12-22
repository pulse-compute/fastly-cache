'use strict';

const assert = require('node:assert/strict');
const { candidate } = require('../fcq-00/freeze.json');
const { tools, evidence } = require('../fc-g1/pins.json');

const ms = 1_000_000;
const followers = ['withdrawn', 'sibling'];
const roles = ['owner', ...followers, 'warm', 'fresh'];
const schedule = [];
for (const budget of [1000, 2000]) for (const arm of ['application', 'probe']) {
  for (const cache of [true, false]) for (const hold of [40, 250]) {
    schedule.push({ budget, arm, cache, hold, wasm: candidate.versions[budget][arm] });
  }
}

class CoordinationError extends Error {}
function requireWitness(condition, reason) {
  if (!condition) throw new CoordinationError(reason);
}

function order(...samples) {
  assert(samples.every((n, i) => Number.isSafeInteger(n) && n >= 0 && (!i || samples[i - 1] <= n)),
    'missing or reversed clock sample');
}

// All times in this check belong to one invocation. The frozen probe brackets
// the wait and reports completed transfer/drop, not the exact decision instant.
function inspectProbe({ wait, stages }, { budget, cache, hold }, role) {
  requireWitness(Array.isArray(wait) && Array.isArray(stages), 'missing probe for ' + role);
  assert.equal(wait.length, 13);
  assert.equal(stages.length, 9);
  assert([...wait, ...stages].every(Number.isSafeInteger));
  const [dispatch, observed, ready, enter, ticks, wake, released, action, settled, delivered,
    handoff, ack, cleanupFailed] = wait;
  const [initial, admitted, value, headers, body, verify, verified, insert, closed] = stages;
  const deadline = budget * ms;
  const cutoff = dispatch < 0 ? null :
    Math.min(dispatch + candidate.wait.capMs * ms, deadline - candidate.wait.reserveMs * ms);
  const waiter = followers.includes(role);
  const drop = cache && waiter && hold === 250;
  assert.equal(cleanupFailed, 0, 'cleanup failure');
  order(initial, admitted, handoff);
  assert(handoff < deadline, 'late handoff');
  let last = admitted;
  if (cache && role !== 'fresh') {
    if (waiter) requireWitness(ready === 0 && ack === 1, role + ' lacks a pending acknowledgement');
    else assert(ack === 0 && [0, 1].includes(ready));
    order(admitted, dispatch, observed, enter, wake, released, settled, delivered, handoff);
    assert(ticks > 0 && ticks === Math.floor((cutoff - enter) / ms), 'wrong wait grant');
    assert.equal(action, drop ? 1 : 2, 'wrong waiter disposition');
    if (!drop) assert(released < cutoff, 'transfer crossed cutoff');
    last = delivered;
  } else {
    assert.deepEqual(wait.slice(0, 10), [-1, -1, -1, -1, 0, -1, -1, 0, -1, -1], 'unexpected lookup');
    assert.equal(ack, 0);
  }
  if (role === 'owner' || (!cache && role !== 'fresh')) {
    order(last, value, headers, body);
    last = body;
  } else assert.deepEqual([value, headers, body], [-1, -1, -1], 'unexpected value read');
  if (drop || role === 'fresh') assert.deepEqual([verify, verified], [-1, -1], 'unexpected final check');
  else order(last, verify, verified, handoff);
  if (cache && role === 'owner') order(verified, insert, closed, handoff);
  else assert.deepEqual([insert, closed], [-1, -1], 'unexpected publication');
  const lookup = dispatch >= 0;
  return {
    deadline, dispatch, cutoff,
    wake, dispatchToWake: lookup ? wake - dispatch : null,
    disposition: ['none', 'drop', 'transfer'][action], released, delivered,
    verify, verified, insert, closed, handoff
  };
}

// Origin events and HTTP receipts share one driver clock. Cross-request
// causality comes from the barriers, never from guest timestamps.
function checkTrial({ spec, events, responses }) {
  const { budget, arm, cache, hold } = spec;
  const slow = cache && hold === 250;
  const probe = arm === 'probe';
  const names = events.map(e => e.name);
  const accounted = new Set(['value']);
  const guestNs = {};
  order(...events.map(e => e.ns));
  const unique = name => {
    const i = names.indexOf(name);
    requireWitness(i >= 0 && names.lastIndexOf(name) === i, 'missing or duplicate ' + name);
    accounted.add(name);
    return i;
  };
  const before = (...steps) => {
    let last = -1;
    for (const name of steps) {
      const i = unique(name);
      requireWitness(i > last, 'out of order ' + name);
      last = i;
    }
  };
  const expected = {
    owner: [200, cache ? 'filled' : 'bypass'],
    withdrawn: slow ? [503, 'timeout'] : [403, null],
    sibling: slow ? [503, 'timeout'] : [200, cache ? 'hit' : 'bypass'],
    warm: [200, cache ? 'hit' : 'bypass'],
    fresh: [403, null]
  };
  // Check actual bodies even if the requested coordination was incomplete.
  for (const role of roles) {
    const row = responses[role];
    requireWitness(row, 'missing response for ' + role);
    const [status, result] = expected[role];
    assert.equal(row.body, ({ 200: 'exact', 403: 'denied', 503: 'unavailable' })[status], role + ' body');
    assert.deepEqual([row.status, row.result], [status, result], role + ' response');
    assert.equal(row.validator, false);
    if (status === 200) assert.equal(row.cacheControl, 'private, no-store');
    if (probe) guestNs[role] = inspectProbe(row, spec, role);
    else assert.deepEqual([row.wait, row.stages], [null, null]);
  }
  assert.deepEqual(Object.keys(responses).sort(), [...roles].sort());
  const reads = names.filter(name => name === 'value').length;
  assert.equal(reads, cache ? 1 : 4, 'value GET count');
  before('owner:admit', 'owner:verify', 'withdraw', 'release', 'owner:allow', 'owner:response',
    'warm:admit', 'warm:verify', 'warm:allow', 'warm:response', 'fresh:deny', 'fresh:response');
  assert(names.indexOf('value') > unique('owner:admit') && names.indexOf('value') < unique('owner:verify'));
  if (!cache) {
    const positions = names.flatMap((n, i) => n === 'value' ? [i] : []);
    assert(positions[1] > unique('owner:verify') && positions[2] < unique('withdraw'));
    assert(positions[3] > unique('warm:admit') && positions[3] < unique('warm:verify'));
  }
  const heldNs = events[unique('release')].ns - events[unique('withdraw')].ns;
  requireWitness(heldNs >= hold * ms, 'short owner hold');
  for (const role of followers) {
    const check = role + ':verify';
    const received = role + ':response';
    before('owner:verify', role + ':admit', 'withdraw', received, 'warm:admit');
    if (probe && cache) {
      before(role + ':admit', role + ':pending', 'withdraw', role + ':ack', 'release');
      before(role + ':ack', received);
    }
    if (slow) {
      before(received, 'release');
      assert(!names.includes(check), 'timeout reached verification');
    } else {
      if (cache) before('owner:allow', check);
      else before(role + ':admit', check, 'withdraw');
      const answer = role + (role === 'withdrawn' ? ':deny' : ':allow');
      before('release', answer, received);
      before(check, answer);
    }
  }
  // Reject any unaccounted call, including a hidden retry or a second check.
  assert(names.every(name => accounted.has(name)), 'extra event');
  const readers = Object.fromEntries(roles.map(role => {
    const { status, result } = responses[role];
    return [role, { status, result, guestNs: guestNs[role] ?? null }];
  }));
  return { budget, arm, cache, hold, reads, heldNs, readers,
    coordination: !cache ? 'verification' : probe ? 'both-pending' : 'admission-only',
    outcome: !cache ? 'direct' : slow ? 'strict-unavailable' : 'strict-served' };
}

function review(report) {
  assert.equal(report.schema, 'fastly-cache.fc-g2.v1');
  assert.equal(report.scored, false);
  assert.equal(report.input, evidence.indexSha256);
  assert.equal(report.viceroy, tools.viceroySha256);
  assert.equal(report.failure, undefined, 'incomplete run');
  assert.deepEqual(report.trials.map(t => t.spec), schedule);
  const keys = report.trials.map(t => t.keySha256);
  assert(keys.every(k => /^[a-f0-9]{64}$/.test(k)) && new Set(keys).size === keys.length, 'trial key reuse');
  return report.trials.map(checkTrial);
}

if (require.main === module) {
  assert.equal(process.argv.length, 3, 'Usage: node review.cjs LOCAL_JSON');
  const trials = review(JSON.parse(require('node:fs').readFileSync(process.argv[2])));
  console.log(JSON.stringify({ scored: false, trials }, null, 2));
}
module.exports = { CoordinationError, requireWitness, followers, schedule, checkTrial, review };

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { tools, evidence } = require('../fc-g1/pins.json');
const { CoordinationError, schedule, review } = require('./review.cjs');

// Synthetic clocks, with a deliberately different time origin per request.
// The owner starts its verification before either follower is launched.
function sample(role, spec) {
  const { cache, hold, arm } = spec;
  const owner = role === 'owner';
  const follower = role === 'withdrawn' || role === 'sibling';
  const fresh = role === 'fresh';
  const denied = fresh || role === 'withdrawn';
  const timeout = cache && follower && hold === 250;
  const status = timeout ? 503 : denied ? 403 : 200;
  const result = timeout ? 'timeout' : denied ? null : !cache ? 'bypass' : owner ? 'filled' : 'hit';
  const row = { status, result, body: timeout ? 'unavailable' : denied ? 'denied' : 'exact',
    cacheControl: status === 200 ? 'private, no-store' : null, validator: false, wait: null, stages: null };
  if (arm === 'application') return row;
  const lookup = cache && !fresh;
  const start = role === 'sibling' ? 7 : 3;
  const wake = start + (timeout ? 151 : follower ? 45 : 1);
  const last = lookup ? wake + 3 : 2;
  const fetch = !fresh && (owner || !cache);
  const verified = !timeout && !fresh;
  const end = last + 6 + (owner || !cache ? hold : 0);
  const ns = n => n * 1e6;
  row.wait = lookup
    ? [ns(start), ns(start), follower ? 0 : 1, ns(start + 1), 149, ns(wake), ns(wake + 1),
      timeout ? 1 : 2, ns(wake + 2), ns(last), ns(end + 3), follower ? 1 : 0, 0]
    : [-1, -1, -1, -1, 0, -1, -1, 0, -1, -1, ns(end + 3), 0, 0];
  row.stages = [0, ns(1), ...(fetch ? [ns(last + 1), ns(last + 2), ns(last + 3)] : [-1, -1, -1]),
    ...(verified ? [ns(last + 4), ns(end)] : [-1, -1]),
    ...(cache && owner ? [ns(end + 1), ns(end + 2)] : [-1, -1])];
  return row;
}

function fixture() {
  const trials = structuredClone(schedule).map((spec, i) => {
    const { arm, hold, cache } = spec;
    const probe = cache && arm === 'probe';
    const timeout = cache && hold === 250;
    const receipts = ['sibling:response', 'withdrawn:response'];
    const names = ['owner:admit', 'value', 'owner:verify', 'sibling:admit', 'withdrawn:admit'];
    if (probe) names.push('withdrawn:pending', 'sibling:pending');
    if (!cache) names.push('value', 'value', 'withdrawn:verify', 'sibling:verify');
    names.push('withdraw');
    if (probe) names.push('withdrawn:ack', 'sibling:ack');
    if (timeout) names.push(...receipts);
    names.push('release', 'owner:allow');
    if (cache && !timeout) names.push('sibling:verify', 'withdrawn:verify');
    if (!timeout) names.push('sibling:allow', 'withdrawn:deny', ...receipts);
    names.push('owner:response', 'warm:admit');
    if (!cache) names.push('value');
    names.push('warm:verify', 'warm:allow', 'warm:response', 'fresh:deny', 'fresh:response');
    const events = names.map((name, n) => ({ name, ns: (n + (n >= names.indexOf('release') ? hold : 0)) * 1e6 }));
    const responses = {};
    for (const role of ['owner', 'withdrawn', 'sibling', 'warm', 'fresh']) responses[role] = sample(role, spec);
    return { spec, responses, events, keySha256: i.toString(16).padStart(64, '0') };
  });
  return { schema: 'fastly-cache.fc-g2.v1', input: evidence.indexSha256, viceroy: tools.viceroySha256,
    scored: false, trials };
}

function reject(change, expected) {
  const report = fixture();
  change(report.trials, report);
  assert.throws(() => review(report), expected);
}

test('FC-G2 separates admission, witnessed waits and cache-free verification in all 16 cells', () => {
  const rows = review(fixture());
  assert.equal(rows.length, 16);
  assert.equal(rows.filter(r => r.outcome === 'strict-unavailable').length, 4);
  assert.equal(rows.filter(r => r.coordination === 'both-pending').length, 4);
  assert.equal(rows.filter(r => r.coordination === 'admission-only').length, 4);
  assert.equal(rows.filter(r => r.outcome === 'direct' && r.reads === 4).length, 8);
  assert.equal(rows[1].readers.sibling.guestNs, null);
  assert.equal(rows[5].readers.sibling.guestNs.disposition, 'drop');
});

test('FC-G2 requires each distinct pending witness, its own acknowledgement and ordered release', () => {
  for (const role of ['withdrawn', 'sibling']) {
    reject(t => { t[4].responses[role].wait[11] = 0; }, CoordinationError);
    reject(t => { t[5].responses[role].wait[2] = 1; }, CoordinationError);
    reject(t => { t[5].events.find(e => e.name === role + ':pending').name = 'withdraw'; }, CoordinationError);
    reject(t => { t[4].events = t[4].events.filter(e => e.name !== role + ':ack'); }, CoordinationError);
  }
  reject(t => { t[5].events.find(e => e.name === 'sibling:pending').name = 'withdrawn:pending'; }, CoordinationError);
  reject(t => { t[5].events.forEach(e => { e.ns = 1; }); }, CoordinationError);
  reject(t => { t[5].events.find(e => e.name === 'release').name = 'missing'; }, CoordinationError);
});

test('FC-G2 rejects late transfers, wrong grants, failed drops and unexplained publication', () => {
  reject(t => { t[4].responses.sibling.wait[4]++; }, /grant/);
  reject(t => { t[5].responses.sibling.wait[7] = 2; }, /disposition/);
  reject(t => { t[5].responses.withdrawn.wait[12] = 1; }, /cleanup/);
  reject(t => { t[4].responses.owner.stages[8] = -1; }, /clock/);
  reject(t => { t[4].responses.warm.stages[7] = 10; }, /publication/);
  reject(t => { t[4].responses.sibling.wait[10] = 1000e6; }, /handoff/);
  reject(t => {
    const row = t[4].responses.withdrawn;
    row.wait.splice(6, 5, 153e6, 2, 154e6, 155e6, 159e6);
    row.stages.splice(5, 2, 156e6, 157e6);
  }, /cutoff/);
});

test('FC-G2 cannot substitute later reads, leak content, or credit a bypass as a hit', () => {
  reject(t => { t[5].responses.withdrawn = t[5].responses.fresh; }, /body/);
  reject(t => { t[1].responses.sibling = t[1].responses.warm; }, /body/);
  reject(t => { t[4].responses.withdrawn.body = 'exact'; }, /body/);
  reject(t => { t[5].responses.withdrawn.validator = true; });
  reject(t => { t[6].responses.sibling.result = 'hit'; }, /response/);
  reject(t => { t[7].responses.sibling.wait[0] = 1; }, /lookup/);
  reject(t => { t[7].events.splice(1, 1); }, /GET count/);
  reject(t => { t[5].responses.withdrawn.stages[5] = 1; }, /final check/);
});

test('FC-G2 rejects reused keys, partial runs, swapped binaries and score claims', () => {
  reject(t => { t[1].keySha256 = t[0].keySha256; }, /reuse/);
  reject(t => t.pop());
  reject(t => { t[0].spec.wasm = t[4].spec.wasm; });
  reject((_, report) => { report.scored = true; });
  reject((_, report) => { report.failure = { kind: 'coordination' }; }, /incomplete/);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fields, instrument } = require('./instrument.cjs');
const { inspect, checkOverlap } = require('./trace.cjs');
const pins = require('./pins.json');
const { policy } = require('../fcq-00/verify.cjs');

const ms = 1_000_000;
const hit = {
  budgetMs: 1000, dispatch: 10 * ms, cutoffNs: 160 * ms, observed: 11 * ms, readiness: 0,
  acknowledged: 1, ackEnd: 14 * ms, enter: 15 * ms, granted: 145, selectStart: 15 * ms + 10,
  wake: 70 * ms, selectStatus: 0, selected: 0, decision: 70 * ms + 10,
  releaseStart: 71 * ms, releaseAt: 72 * ms, transfer: 2, releaseStatus: 0, cleanupAt: 73 * ms,
  cleanupFailed: 0, settled: 74 * ms, delivered: 75 * ms, phaseInitial: 0, phaseAuthorized: 9 * ms,
  phaseValue: -1, phaseHeaders: -1, phaseBody: -1, phaseVerify: 76 * ms, phaseVerified: 78 * ms,
  phaseInsert: -1, phaseClosed: -1, handoff: 80 * ms
};
const wire = values => fields.map(k => ({ ...hit, ...values })[k]).join(',');
const context = { budget: 1000, status: 200, label: 'hit' };
const check = changes => inspect(wire(changes), context);

test('pins cover both arms and budgets without reusing any scored Wasm', () => {
  const { freeze, retest } = policy();
  assert.equal(pins.scored, false);
  assert.deepEqual(fields, pins.fields);
  assert.equal(new Set(fields).size, fields.length);
  assert.equal(pins.builds.length, 4);
  const hashes = new Set();
  for (const arm of freeze.acceptance.arms) for (const budget of retest.protocol.budgetsMs) {
    const parent = arm === 'historical' ? retest.historical : freeze.candidate;
    const version = parent.versions[budget];
    const row = pins.builds.find(b => b.arm === arm && b.budget === budget);
    assert.equal(row.parent, version.probeSource);
    assert.equal(row.grant, parent.grant);
    assert.notEqual(row.source, row.parent);
    hashes.add(row.wasm).add(version.application).add(version.probe);
  }
  assert.equal(hashes.size, 12);
  assert.throws(() => instrument('', 'standalone', 1000), /Unexpected probe site/);
});

test('measure select and release separately and charge the marker to the original budget', () => {
  const t = check();
  assert.equal(t.selectNs, 55 * ms - 10);
  assert.equal(t.releaseNs, ms);
  assert.equal(t.wakeMinusCutoffNs, -90 * ms);
  assert.throws(() => check({ granted: 150 }), /select grant/);
  assert.throws(() => check({ cutoffNs: 164 * ms }), /cutoff/);
  assert.throws(() => check({ ackEnd: 16 * ms }), /clock/);
  assert.throws(() => check({ acknowledged: -1 }), /acknowledgement/);
});

test('reject missing samples, duplicated headers, invalid integers and mismatched budgets', () => {
  for (const raw of [null, '', wire() + ',' + wire(), wire().replace(',0,', ',,'),
    wire().replace('1000', '1e3'), wire().replace('1000', '9007199254740992')]) {
    assert.throws(() => inspect(raw, context));
  }
  for (const k of ['dispatch', 'observed', 'readiness', 'enter', 'selectStart', 'wake', 'decision',
    'releaseStart', 'releaseAt', 'cleanupAt', 'settled', 'delivered', 'phaseVerified', 'handoff']) {
    assert.throws(() => check({ [k]: -1 }), undefined, k);
  }
  assert.throws(() => check({ budgetMs: 2000 }));
  assert.throws(() => check({ cleanupFailed: 1 }), /cleanup/);
  assert.throws(() => check({ releaseStatus: 1 }), /release/);
  assert.throws(() => check({ selected: -1 }), /readiness/);
  assert.throws(() => check({ selectStatus: 1 }), /select error/);
});

test('separate late decisions, late transfer starts, blocking overruns and late delivery', () => {
  const later = { releaseAt: 161 * ms, cleanupAt: 162 * ms, settled: 163 * ms, delivered: 164 * ms,
    phaseVerify: 165 * ms, phaseVerified: 166 * ms, handoff: 167 * ms };
  assert.throws(() => check({ ...later, decision: 160 * ms, releaseStart: 160 * ms }), /readiness/);
  assert.throws(() => check({ ...later, releaseStart: 160 * ms }), /late transfer start/);
  assert.throws(() => check(later), /crossed cutoff/);
  assert.throws(() => check({ delivered: 1000 * ms, handoff: 1001 * ms }), /late delivery/);
});

test('an expired owner exposes incomplete phases and cannot prove teardown', () => {
  const expiry = { phaseValue: 76 * ms, phaseVerify: -1, phaseVerified: -1, cleanupAt: -1,
    handoff: 1001 * ms, acknowledged: 0, ackEnd: -1 };
  const inspectExpiry = patch => inspect(wire({ ...expiry, ...patch }), { budget: 1000, status: 504, label: null });
  assert.equal(inspectExpiry().cleanupAt, -1);
  assert.throws(() => inspectExpiry({ handoff: 999 * ms }), /deadline/);
  assert.throws(() => inspectExpiry({ phaseInsert: 90 * ms }));
  assert.throws(() => check(expiry));
});

test('overlap requires ordered acknowledgements and distinct follower receipts', () => {
  const revocation = ['held', 'pending-01', 'revoked', 'release', 'verify-00', 'verify-01', 'received-01'];
  checkOverlap(revocation, 'revoke');
  assert.throws(() => checkOverlap(revocation, 'prompt'));
  assert.throws(() => checkOverlap([...revocation, 'release'], 'revoke'));
  assert.throws(() => checkOverlap(revocation.toSpliced(2, 2, 'release', 'revoked'), 'revoke'));
  const slow = ['held', ...Array.from({ length: 11 }, (_, i) => 'received-' + String(i + 1).padStart(2, '0')),
    'drops-ack', 'release', 'verify-00'];
  checkOverlap(slow, 'slow');
  assert.throws(() => checkOverlap(slow.toSpliced(11, 1), 'slow'));
  assert.throws(() => checkOverlap(slow.toSpliced(11, 2, 'drops-ack', 'received-11'), 'slow'));
});

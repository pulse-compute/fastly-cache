'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { inspect, review, separation } = require('./review.cjs');

const ms = 1_000_000;
function sample({ dispatch = 10, enter = 15, ticks = 145, wake = 80, release = wake + 1,
  drop = false, cleanup = 0 } = {}) {
  return {
    trace: [dispatch * ms, (dispatch + 1) * ms, 0, enter * ms, ticks, wake * ms,
      release * ms, drop ? 1 : 2, (release + 1) * ms, (release + 2) * ms,
      (release + 3) * ms, 0, cleanup],
    phases: [0, 5 * ms, -1, -1, -1, -1, -1, -1, -1],
    label: drop ? 'timeout' : 'hit', status: 200
  };
}
const probe = options => inspect('probe', 1000, sample(options));

test('the pending observation consumes part of the original cap', () => {
  assert.equal(probe().cutoff, 160 * ms);
  assert.throws(() => probe({ ticks: 150 }), /select grant/);
  assert.equal(probe({ dispatch: 700, enter: 720, ticks: 30, wake: 740 }).cutoff, 750 * ms);
  assert.throws(() => probe({ dispatch: 700, enter: 720, ticks: 130, wake: 740 }), /select grant/);
});

test('the readiness decision precedes handle release', () => {
  assert.equal(probe({ wake: 159, release: 161 }).action, 'transfer');
  assert.throws(() => probe({ wake: 160 }), /late acquisition/);
  assert.equal(probe({ drop: true, wake: 160 }).action, 'drop');
  assert.equal(probe({ drop: true, wake: 161 }).wakeMinusCutoff, ms);
  assert.equal(probe({ drop: true, enter: 15.5, ticks: 144, wake: 159.5 }).action, 'drop');
  assert.equal(probe({ drop: true, wake: 185 }).exceedsLagGate, false);
  assert.equal(probe({ drop: true, wake: 186 }).exceedsLagGate, true);
});

test('reject missing clocks, reversed events, cleanup failures and late delivery', () => {
  assert.throws(() => probe({ wake: -1 }), /clock order/);
  assert.throws(() => probe({ release: 79 }), /clock order/);
  assert.throws(() => probe({ cleanup: 1 }));
  assert.throws(() => probe({ release: 998 }), /late lookup delivery/);
});

test('network latency cannot supply missing guest evidence', () => {
  assert.equal(inspect('bounded', 2000, { ms: 950, offset: 12 }), null);
  assert.throws(() => inspect('bounded', 2000, sample()));
  assert.throws(() => inspect('probe', 2000, { ms: 950 }));
});

test('a perfect receipt split can allow a range of thresholds or disappear', () => {
  const pairs = [{ label: 'hit', gap: -5 }, { label: 'hit', gap: 112 }, { label: 'timeout', gap: 189 }];
  assert.deepEqual(separation(pairs), { compared: 3, maxHit: 112, minTimeout: 189, mismatches: 0 });
  assert.equal(separation([...pairs, { label: 'timeout', gap: 40 }]).mismatches, 1);
});

test('an altered archive cannot inherit the historical findings', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'plan.json'), '[]');
  assert.throws(() => review(dir), /plan.json/);
});

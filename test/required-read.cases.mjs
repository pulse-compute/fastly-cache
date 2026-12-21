import assert from 'node:assert/strict';
import test from 'node:test';
import definitions from '../definitions.cjs';
import boundary from './boundary/cases.cjs';
import { expectedRead, originPlan } from './required-read.mjs';

// Illustrative costs only. No default allocation for an application.
const ms = 1000000n;
const limits = { origin: 200n*ms, verify: 20n*ms, final: 60n*ms, send: 20n*ms, settle: 50n*ms };
const clock = { previous: 0n, now: 150n*ms, deadline: 1000n*ms };
const request = { mode: 'required', admission: 'current', clean: true, current: 'current',
  attempts: 0, permitted: true, clock, limits, returned: 300n*ms, found: true, valid: true,
  beforeFill: 'current', write: 'filled', final: 'current' };
const trace = (lookup, changes) => expectedRead({ ...request, lookup, ...changes });
const check = (lookup, expected, changes) => assert.deepEqual(trace(lookup, changes), expected.split(' '));

test('required profile covers the package lookup union and retains the existing example controls', () => {
  assert.deepEqual(definitions.lookup.variants.map(v => v.status), ['hit','miss','bypass','error','timeout','skipped']);
  for (const outcome of ['timeout', 'skip']) {
    const old = name => boundary.find(row => row.name === name + ' ' + outcome);
    assert.equal(old('required').status, 503);
    assert.equal(old('optional').body, 'Home');
  }
  check('hit', 'lookup verify recheck serve');
  check('miss', 'lookup owner-get verify fill recheck serve');
  check('bypass', 'lookup bypass-get verify recheck serve');
  check('hit', 'lookup verify recheck denied', { final: 'denied' });
  check('error', 'lookup unavailable');
  check('other', 'lookup unavailable');
});

test('an exact fit fails closed, one extra nanosecond admits the original bounded read', () => {
  for (const owner of [false, true]) {
    const need = (owner ? 350n : 300n)*ms;
    const sample = slack => ({ ...clock, deadline: clock.now + need + slack });
    for (const delta of [-1n, 0n]) assert.equal(originPlan(sample(delta), limits, owner), null);
    assert.deepEqual(originPlan(sample(1n), limits, owner), { stop: 350n*ms, reserve: need - 200n*ms });
    for (const field of Object.keys(limits)) {
      if (!owner && field === 'settle') continue;
      for (const value of [undefined, 0n, -1n, 0.5]) {
        assert.equal(originPlan(clock, { ...limits, [field]: value }, owner), null);
      }
    }
  }
});

for (const outcome of ['timeout', 'skipped']) {
  test(outcome + ' permits one non-owning read only for a live, admitted required reader', () => {
    check(outcome, 'lookup fallback-get verify recheck serve');
    check(outcome, 'lookup omit', { mode: 'optional' });
    check(outcome, 'lookup denied', { mode: 'optional', final: 'denied' });
    check(outcome, 'denied', { admission: 'denied' });
    check(outcome, 'not-modified', { unchanged: true });
    check(outcome, 'lookup denied', { mode: 'optional', final: 'denied' });
    check(outcome, 'denied', { unchanged: true, final: 'denied' });
    check(outcome, 'lookup changed', { current: 'changed' });
    check(outcome, 'lookup terminated', { aborted: true });
    for (const changes of [{ clean: false }, { permitted: false }, { attempts: 1 }, { limits: null },
      { clock: { ...clock, now: 750n*ms } }]) check(outcome, 'lookup unavailable', changes);
    check(outcome, 'lookup expired', { clock: null });
    for (const now of [undefined, -1n, clock.deadline, clock.deadline + 1n])
      check(outcome, 'lookup expired', { clock: { ...clock, now } });
    check(outcome, 'lookup expired', { clock: { ...clock, previous: clock.now + 1n } });
    check(outcome, 'lookup fallback-get verify recheck serve', { returned: 350n*ms - 1n });
    check(outcome, 'lookup fallback-get unavailable', { returned: 350n*ms });
    check(outcome, 'lookup fallback-get expired', { returned: clock.deadline });
    check(outcome, 'lookup fallback-get verify unavailable', { valid: false });
    for (const final of ['changed', 'denied', 'unavailable'])
      check(outcome, 'lookup fallback-get verify recheck ' + final, { final });
    check(outcome, 'lookup fallback-get verify recheck expired', { expired: true });
    check(outcome, 'lookup fallback-get verify recheck terminated', { disconnected: true });
  });
}

test('invalid data never grants a retry or a repair claim', () => {
  check('hit', 'lookup verify unavailable', { valid: false });
  check('bypass', 'lookup bypass-get unavailable', { found: false });
  check('miss', 'lookup owner-get cancel unavailable', { found: false });
  check('miss', 'lookup owner-get verify cancel unavailable', { valid: false });
  check('miss', 'lookup owner-get verify cancel uncertain unavailable', { valid: false, cancel: 'unknown' });
  check('miss', 'lookup owner-get verify expired', { expiredBeforeFill: true });
  check('miss', 'lookup owner-get verify cancel changed', { beforeFill: 'changed' });
  check('miss', 'lookup cancel unavailable', { clock: { ...clock, now: 675n*ms } });
});

test('settlement is single-use and independent of the final response decision', () => {
  const failure = definitions.fill.variants.find(v => v.status === 'error');
  const outcomes = failure.fields.find(field => field.name === 'outcome').values;
  for (const write of ['filled', 'bypass', ...outcomes]) {
    check('miss', 'lookup owner-get verify fill recheck serve', { write });
    check('miss', 'lookup owner-get verify fill recheck changed', { write, final: 'changed' });
    check('miss', 'lookup owner-get verify fill recheck expired', { write, expired: true });
  }
});

test('a skip can leave enough budget, and cleanup can exhaust an otherwise affordable timeout', () => {
  const skip = { ...clock, deadline: 20000n*ms, now: 149500000n };
  const late = { ...skip, now: 19750n*ms };
  check('skipped', 'lookup fallback-get verify recheck serve', { clock: skip });
  check('timeout', 'lookup unavailable', { clock: late });
  check('skipped', 'lookup fallback-get verify recheck serve', {
    clock: late, limits: { ...limits, origin: 100n*ms }, returned: 19800n*ms
  });
});

test('waiters may match uncached demand, without a claim or a second origin attempt', () => {
  const waiters = Array.from({ length: 32 }, (_, i) => i % 2 ? 'timeout' : 'skipped');
  const events = [trace('miss'), ...waiters.map(status => trace(status))].flat();
  assert.equal(events.filter(e => e.endsWith('-get')).length, 33);
  assert.equal(events.filter(e => e === 'fill').length, 1);
  assert.equal(events.filter(e => e === 'cancel').length, 0);
  assert.equal(events.filter(e => e === 'serve').length, 33);
  for (const status of ['miss', 'bypass', ...new Set(waiters)]) {
    for (const blocked of [{ permitted: false }, { attempts: 1 }])
      check(status, status === 'miss' ? 'lookup cancel unavailable' : 'lookup unavailable', blocked);
  }
});

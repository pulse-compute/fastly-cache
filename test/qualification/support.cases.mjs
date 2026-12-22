// FC-G0. Exercise existing decisions with synthetic observations only.
// Nothing here scores trials or changes the frozen qualification policy.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import definitions from '../../definitions.cjs';
import { expectedRead } from '../required-read.mjs';
import { fields } from './fcq-01/instrument.cjs';
import { inspect } from './fcq-01/trace.cjs';
import { checkTrial } from './fcq-02/audit.cjs';
import { plan } from './fcq-02/plan.mjs';

test('FC-G0 records a decision for every operation result', () => {
  // Both lookup profiles lower to the same operation and result contract.
  const expected = [...new Set(Object.values(definitions).flatMap(def =>
    def.variants.map(v => def.operation + '.' + v.status)))];
  const text = readFileSync(new URL('./support.md', import.meta.url), 'utf8');
  const rows = text.split('\n').filter(line => /^\|\s*`\w+\.\w+`/.test(line));
  const results = rows.map(line => {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    assert.equal(cells.length, 5, line);
    assert.ok(cells.every(Boolean), line);
    return cells[0].slice(1, -1);
  });
  assert.deepEqual(results.sort(), expected.sort());
});

// Times are local to each invocation. Only 01 uses the FCQ-02 pending marker.
function probe(budget, who, drop = false) {
  const owner = who === '00', marker = who === '01';
  const ms = 1_000_000;
  const wake = (drop ? 160 : 70) * ms;
  const raw = {
    budgetMs: budget, phaseInitial: 0, phaseAuthorized: 9 * ms,
    dispatch: 10 * ms, cutoffNs: 160 * ms, observed: 11 * ms, readiness: Number(owner || who === '13'),
    acknowledged: Number(marker), ackEnd: marker ? 14 * ms : -1,
    enter: 15 * ms, granted: 145, selectStart: 15 * ms + 1, wake,
    selectStatus: 0, selected: drop ? -1 : 0, decision: wake + ms,
    releaseStart: wake + 2 * ms, releaseAt: wake + 4 * ms, releaseStatus: 0, transfer: drop ? 1 : 2,
    cleanupAt: wake + (owner ? 14 : drop ? 3 : 5) * ms, cleanupFailed: 0,
    settled: wake + 5 * ms, delivered: wake + 6 * ms,
    phaseValue: owner ? wake + 7 * ms : -1, phaseHeaders: owner ? wake + 8 * ms : -1,
    phaseBody: owner ? wake + 9 * ms : -1, phaseVerify: drop ? -1 : wake + 10 * ms,
    phaseVerified: drop ? -1 : wake + 11 * ms, phaseInsert: owner ? wake + 12 * ms : -1,
    phaseClosed: owner ? wake + 15 * ms : -1, handoff: wake + 16 * ms
  };
  return fields.map(field => raw[field]).join(',');
}

for (const budget of [1000, 2000]) {
  test('FC-G0 separates waiter safety, revocation, sibling service and origin work at ' + budget + ' ms', () => {
    const t = plan.find(t => t.mode === 'revoke' && t.diagnostic && t.budget === budget);
    assert.ok(t);
    const row = {
      id: t.id,
      signals: ['start', 'prime', 'held'].map(op => ({ op, status: 200 })),
      requests: [
        ['00', 200, 'filled', 'exact'], ['01', 403, null, 'denied'],
        ['02', 200, 'hit', 'exact'], ['13', 200, 'hit', 'exact']
      ].map(([who, status, label, body]) => ({ who, status, label, body, ms: 180, raw: probe(budget, who) }))
    };
    const events = ['held-write!xx', 'held-seen!00', 'released!xx', 'pending-write!01',
      'pending-seen!xx', 'revoked-write!01', 'denied!01', 'value!xx',
      ...row.requests.flatMap(r => ['current!' + r.who, 'verify!' + r.who])
    ].map(e => 'r!' + t.id + '!' + e + '!DEN');
    const check = (trial, receipts = events) => checkTrial(t, trial, receipts, false);
    check(row);

    // A clean drop can satisfy the wait rules and still lose either required response.
    for (const i of [1, 2]) {
      const trial = structuredClone(row);
      const r = trial.requests[i];
      Object.assign(r, { status: 503, label: 'timeout', body: 'unavailable', raw: probe(budget, r.who, true) });
      const trace = inspect(r.raw, { budget, status: r.status, label: r.label });
      assert.equal(trace.transfer, 1);
      assert.equal(trace.cleanupFailed, 0);
      const withoutVerify = events.filter(e => !e.includes('!verify!' + r.who + '!') &&
        !e.includes('!denied!' + r.who + '!'));
      assert.throws(() => check(trial, withoutVerify), new RegExp('response ' + t.id + '/' + r.who));
    }
    assert.throws(() => check(row, events.filter(e => !e.includes('!verify!01!'))), /origin receipts/);

    // The guarded reader may serve verified bytes, but this costs a second GET.
    const ms = 1_000_000n;
    const guarded = {
      mode: 'required', admission: 'current', lookup: 'timeout', clean: true,
      current: 'current', attempts: 0, permitted: true, valid: true, found: true, final: 'current',
      clock: { previous: 166n * ms, now: 180n * ms, deadline: BigInt(budget) * ms },
      limits: { origin: 200n * ms, verify: 20n * ms, final: 60n * ms, send: 20n * ms },
      returned: 200n * ms
    };
    assert.deepEqual(expectedRead({ ...guarded, clean: false }), ['lookup', 'unavailable']);
    assert.deepEqual(expectedRead({ ...guarded, current: 'denied' }), ['lookup', 'denied']);
    assert.deepEqual(expectedRead(guarded), ['lookup', 'fallback-get', 'verify', 'recheck', 'serve']);
    const fallback = structuredClone(row);
    fallback.requests[2].label = 'fallback';
    const extraRead = [...events, 'r!' + t.id + '!value!xx!DEN'];
    assert.throws(() => check(fallback, extraRead), /response .*\/02/);
    assert.throws(() => check(row, extraRead), /origin receipts/);
  });
}

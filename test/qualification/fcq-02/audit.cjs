'use strict';

const assert = require('node:assert/strict');
const { plan, optional, roles } = require('./plan.mjs');
const { inspect } = require('../fcq-01/trace.cjs');

function expected(t) {
  const rows = new Map();
  const add = (who, status, label, body) => rows.set(who, [status, label, body]);
  const hit = who => add(who, 200, 'hit', 'exact');
  const degraded = who => add(who, optional(t, who) ? 200 : 503, t.mode === 'slow' ? 'timeout' : 'skipped',
    optional(t, who) ? 'omitted' : 'unavailable');
  const recovery = ['cancel', 'interrupt', 'skip'].includes(t.mode);
  if (t.mode === 'cancel') add('00', 403, null, 'denied');
  if (t.mode === 'interrupt') add('00', 504, null, 'Gateway Timeout');
  if (t.mode === 'skip') { degraded('00'); degraded('01'); }
  add(recovery ? '12' : '00', 200, 'filled', 'exact');
  if (t.mode === 'prompt' || t.mode === 'slow') {
    for (let i = 1; i <= 11; i++) (t.mode === 'prompt' ? hit : degraded)(String(i).padStart(2, '0'));
  }
  if (t.mode === 'revoke') { add('01', 403, null, 'denied'); hit('02'); }
  hit('13');
  return rows;
}

function checkTrial(t, row, events, hosted) {
  const { mode, budget, diagnostic } = t;
  const expectedRows = expected(t);
  const receipts = [];
  const traces = [];
  const checkPop = pop => { if (hosted) assert.equal(pop, row.edge, 'POP mismatch'); };
  assert.equal(t.id, row.id);
  if (hosted) assert(/^[A-Z0-9]{3,8}$/.test(row.edge) && row.edge !== 'XXX');
  const signals = [...row.signals];
  const take = op => {
    const next = signals.shift();
    assert(next && next.op === op && next.status === 200, 'missing ' + op);
  };
  for (const s of signals) checkPop(s.pop);
  take('start');
  let checks = 1;
  while (signals[0]?.op === 'prime' && signals[0].status === 409) { checks++; signals.shift(); }
  assert(checks <= 6);
  take('prime');
  if (['prompt', 'slow', 'revoke'].includes(mode)) {
    take('held');
    receipts.push('held-write/xx', 'held-seen/00', 'released/xx');
    if (mode === 'slow') {
      take('dropped');
      receipts.push('drops-write/00', 'drops-seen/xx');
    } else if (diagnostic) receipts.push('pending-write/01', 'pending-seen/xx');
    if (mode === 'revoke') receipts.push('revoked-write/01', 'denied/01');
  }
  assert.equal(signals.length, 0);
  receipts.push('value/xx');
  if (mode === 'interrupt') receipts.push('interrupted-write/xx');
  if (['cancel', 'interrupt'].includes(mode)) receipts.push('value/xx');
  assert.deepEqual(row.requests.map(r => r.who).sort(), [...expectedRows.keys()].sort(), 'reader set');
  for (const r of row.requests) {
    const { who, status, body, label, raw } = r;
    checkPop(r.pop);
    assert(!r.transport && Number.isSafeInteger(r.ms) && r.ms >= 0);
    assert.deepEqual([status, label, body], expectedRows.get(who), 'response ' + t.id + '/' + who);
    receipts.push('current/' + who);
    if (['filled', 'hit'].includes(label) || status === 403) receipts.push('verify/' + who);
    if (!diagnostic) { assert.equal(raw, null); continue; }
    const x = inspect(raw, { budget, status, label });
    traces.push(x);
    const marker = (mode === 'prompt' || mode === 'revoke') && who === '01';
    assert.equal(x.acknowledged, Number(marker));
    if (marker) assert(x.readiness === 0 && x.transfer === 2 && x.phaseVerified >= 0);
    if (label === 'timeout') {
      assert(x.readiness === 0 && x.transfer === 1 && x.cutoffNs - x.dispatch === 150000000 && x.granted > 0);
    }
    if (label === 'skipped') assert.equal(x.transfer, 0, 'expected reserve skip before lookup');
    if (status === 403) assert.equal(x.phaseValue >= 0, mode === 'cancel');
  }
  const actual = events.map(key => {
    const [, , stage, who, pop] = key.split('!');
    checkPop(pop);
    return stage + '/' + who;
  });
  assert.deepEqual(actual.sort(), receipts.sort(), 'origin receipts ' + t.id);
  return traces;
}

function checkReadiness(rows, hosted) {
  const remaining = [...rows];
  for (const path of ['ping', ...['origin', ...Object.keys(roles)].map(r => 'deny-' + r)]) {
    const ping = path === 'ping';
    let count = 0, consecutive = 0;
    while (remaining[0]?.path === path) {
      const { row } = remaining.shift();
      count++;
      if (!ping && row) assert(row.requests.every(r => r.status < 200 || r.status >= 300), 'unauthorized success');
      const valid = row && (!hosted || (/^[A-Z0-9]{3,8}$/.test(row.edge) && row.edge !== 'XXX')) && (ping
        ? row.data === 'fcq02' && (!hosted || row.origin === row.edge)
        : row.requests.length === 12 && row.requests.every(r => r.status === 403 && r.denied && (!hosted || r.pop === row.edge)));
      consecutive = valid ? consecutive + 1 : 0;
    }
    assert(count <= (ping ? 20 : 8) && consecutive === (ping ? 1 : 2), 'readiness ' + path);
  }
  assert.equal(remaining.length, 0);
}

function audit(report, digest, hosted) {
  assert.equal(report.digest, digest);
  assert.equal(report.hosted, hosted);
  assert.equal(report.scored, false);
  checkReadiness(report.readiness, hosted);
  assert.deepEqual(report.events, report.confirmed, 'unstable listing');
  assert.equal(new Set(report.events).size, report.events.length, 'duplicate event');
  const groups = new Map(plan.map(t => [t.id, []]));
  for (const key of report.events) {
    assert(/^r!\d{4}![a-z-]+!(xx|\d\d)![A-Z0-9]{3,8}!\d{13}!\d+![a-f0-9-]{36}$/.test(key), 'event shape');
    const group = groups.get(key.slice(2, 6));
    assert(group, 'unexpected trial');
    group.push(key);
  }
  assert.equal(report.trials.length, plan.length);
  const traces = plan.flatMap((t, i) => checkTrial(t, report.trials[i], groups.get(t.id), hosted));
  const requests = report.trials.flatMap(t => t.requests);
  const count = stage => report.events.filter(key => key.split('!')[2] === stage).length;
  return { hosted, scored: false, trials: plan.length, requests: requests.length, traces: traces.length,
    peakWakeLagNs: Math.max(...traces.map(x => x.wakeMinusCutoffNs)), current: count('current'),
    rechecks: count('verify'), reads: count('value'), events: report.events.length,
    omissions: requests.filter(r => r.body === 'omitted').length, unavailable: requests.filter(r => r.status === 503).length,
    verifiedDrops: traces.filter(x => x.transfer === 1).length, verifiedSkips: traces.filter(x => x.transfer === 0).length };
}
module.exports = { audit, checkTrial, checkReadiness };

'use strict';

const assert = require('node:assert/strict');
const { fields } = require('./instrument.cjs');
const { protocol } = require('../retest.json');
const ms = 1_000_000;

function order(...times) {
  assert(times.every((n, i) => n >= 0 && (!i || times[i - 1] <= n)), 'missing or reversed clock');
}

// Interpret only the five diagnostic modes and their recovery reads. Missing
// observations are never replaced by network timing or another invocation.
function inspect(raw, { budget, status, label }) {
  assert(protocol.budgetsMs.includes(budget));
  assert(typeof raw === 'string' && raw.length < 1024, 'missing or oversized x-fcq-01');
  const parts = raw.split(',');
  assert.equal(parts.length, fields.length, 'trace shape');
  const t = Object.fromEntries(fields.map((name, i) => {
    assert(/^(?:-1|-2|0|[1-9]\d*)$/.test(parts[i]) && Number.isSafeInteger(+parts[i]), name);
    return [name, +parts[i]];
  }));
  assert.equal(t.budgetMs, budget);
  const deadline = budget * ms;
  const limit = Math.min(t.dispatch + protocol.wait.capMs * ms, deadline - protocol.wait.reserveMs * ms);
  const skipped = limit - t.dispatch < ms;
  assert.equal(t.cutoffNs, skipped ? -1 : limit, 'effective cutoff');
  order(t.phaseInitial, t.phaseAuthorized, t.dispatch, t.settled, t.delivered, t.handoff);
  assert(t.delivered < deadline, 'late delivery');
  assert.equal(t.handoff >= deadline, status === 504, 'deadline handoff');
  assert.equal(t.cleanupFailed, 0, 'cleanup failed');
  assert.equal(t.acknowledged === 0, t.ackEnd === -1, 'ack clock');
  if (t.acknowledged !== 0) {
    assert.equal(t.acknowledged, 1, 'pending acknowledgement failed');
    assert.equal(t.readiness, 0);
    order(t.observed, t.ackEnd);
  }

  if (t.granted === 0) {
    assert.deepEqual([t.enter, t.selectStart, t.wake, t.selectStatus, t.selected], [-1, -1, -1, -1, -2]);
    if (skipped) {
      assert.deepEqual([t.observed, t.readiness, t.decision, t.releaseStart, t.releaseAt,
        t.releaseStatus, t.transfer, t.cleanupAt], [-1, -1, -1, -1, -1, -1, 0, -1]);
      assert.equal(label, 'skipped');
    } else {
      assert(t.decision > limit - ms, 'unused select grant');
      assert.equal(label, t.decision >= limit ? 'timeout' : 'skipped');
    }
  } else {
    order(t.acknowledged ? t.ackEnd : t.observed, t.enter, t.selectStart, t.wake, t.decision);
    assert(t.granted > 0 && t.granted === Math.floor((limit - t.enter) / ms), 'select grant');
    assert.equal(t.selectStatus, 0, 'select error');
    assert([-1, 0].includes(t.selected));
    assert.equal(t.transfer, t.selected === 0 && t.decision < limit ? 2 : 1, 'readiness decision');
    assert(t.wake - limit <= protocol.peakLagLimitMs * ms, 'wake lag');
  }
  if (!skipped) {
    assert([0, 1].includes(t.readiness), 'missing readiness');
    order(t.dispatch, t.observed, t.acknowledged ? t.ackEnd : t.observed,
      t.decision, t.releaseStart, t.releaseAt, t.settled);
    assert.equal(t.releaseStatus, 0, 'release failed');
    if (t.transfer === 2) {
      assert(t.releaseStart < limit, 'late transfer start');
      assert(t.releaseAt < limit, 'transfer crossed cutoff');
    } else {
      assert.equal(t.transfer, 1);
      assert.equal(label, t.decision < limit && !t.granted ? 'skipped' : 'timeout');
      order(t.releaseStart, t.cleanupAt, t.releaseAt);
    }
  }

  if (label === 'timeout' || label === 'skipped') {
    assert(t.transfer !== 2 && [200, 503].includes(status));
    assert.deepEqual([t.phaseValue, t.phaseHeaders, t.phaseBody, t.phaseVerify, t.phaseVerified,
      t.phaseInsert, t.phaseClosed], Array(7).fill(-1), 'unexpected fallback');
  } else {
    assert.equal(t.transfer, 2);
    if (status === 504) {
      // Interrupted owner. Disposal may happen after the response is sent.
      order(t.delivered, t.phaseValue, t.handoff);
      assert.deepEqual([label, t.phaseHeaders, t.phaseBody, t.phaseVerify, t.phaseVerified,
        t.phaseInsert, t.phaseClosed, t.cleanupAt], [null, -1, -1, -1, -1, -1, -1, -1]);
    } else {
      assert(status === 403 ? label === null : status === 200 && ['hit', 'filled'].includes(label));
      order(t.delivered, t.phaseVerify, t.phaseVerified, t.handoff);
      if (t.phaseValue >= 0) {
        order(t.delivered, t.phaseValue, t.phaseHeaders, t.phaseBody, t.phaseVerify);
        assert(label === 'filled' || status === 403);
        order(t.phaseVerified, t.cleanupAt, t.handoff);
      } else {
        assert.deepEqual([t.phaseValue, t.phaseHeaders, t.phaseBody], [-1, -1, -1]);
        assert(label === 'hit' || status === 403);
        order(t.releaseAt, t.cleanupAt, t.settled);
      }
      if (label === 'filled') order(t.phaseVerified, t.phaseInsert, t.cleanupAt, t.phaseClosed, t.handoff);
      else assert.deepEqual([t.phaseInsert, t.phaseClosed], [-1, -1]);
    }
  }
  return { ...t, selectNs: t.granted ? t.wake - t.selectStart : null,
    releaseNs: t.transfer ? t.releaseAt - t.releaseStart : null,
    wakeMinusCutoffNs: t.granted ? t.wake - limit : null };
}

// These are sequenced by one local origin/driver. Require exactly one
// witness per step. Clocks from the owner and followers never enter here.
function checkOverlap(events, mode) {
  const sequence = (...names) => {
    let last = -1;
    for (const name of names) {
      const index = events.indexOf(name);
      assert(index > last && events.lastIndexOf(name) === index, 'unproven ordering: ' + name);
      last = index;
    }
  };
  if (mode === 'slow') {
    for (let i = 1; i <= 11; i++) {
      sequence('held', 'received-' + String(i).padStart(2, '0'), 'drops-ack', 'release', 'verify-00');
    }
  } else {
    assert(['prompt', 'revoke'].includes(mode));
    sequence('held', 'pending-01', mode === 'prompt' ? 'pending-ack' : 'revoked',
      'release', 'verify-00', 'verify-01', 'received-01');
  }
}

module.exports = { inspect, checkOverlap };

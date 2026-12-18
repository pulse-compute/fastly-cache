'use strict';

// Offline companion to the original scorer. Only interpret the archived run.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { archive, protocol, historical } = require('./retest.json');
const ms = 1_000_000;

const findings = {
  '3307': 'prompt timeouts, application wait unknown',
  '3314': 'warm verification did not finish after transfer',
  '3337': 'slow hits, application wait unknown',
  '3343': 'slow hits, application wait unknown',
  '3428': 'allowed sibling dropped, revoked reader denied',
  '3434': 'allowed sibling dropped, revoked reader denied',
  '7308': 'all prompt followers dropped before a hit was observed',
  '7316': 'held signal failed, overlap unproven',
  '7338': 'missing barrier, failed publication and additional reads',
  '7345': 'owner expired before publication, additional read'
};

function pinned(root, name) {
  const data = readFileSync(join(root, name));
  assert.equal(createHash('sha256').update(data).digest('hex'), archive[name], name);
  return JSON.parse(data);
}

// Only subtract clocks from the same invocation. The pre-select snapshot
// excludes any earlier readiness observation and pending-marker round trip.
function inspect(kind, budget, sample) {
  if (kind === 'bounded') {
    assert(sample.trace == null && sample.phases == null);
    return null;
  }
  assert.equal(kind, 'probe');
  const t = sample.trace;
  assert.equal(t.length, 13);
  assert(t.every(Number.isSafeInteger));
  const [dispatch, observed, ready, enter, ticks, wake, release, action,
    settled, delivered, handoff, ack, cleanup] = t;
  const { capMs, reserveMs } = protocol.wait;
  const cutoff = Math.min(dispatch + capMs * ms, (budget - reserveMs) * ms);
  const ordered = [0, dispatch, observed, enter, wake, release, settled, delivered, handoff];
  assert(ordered.every((v, i) => i === 0 || v >= ordered[i-1]), 'clock order');
  assert([0, 1].includes(ready) && [0, 1].includes(ack));
  assert(ticks > 0 && ticks === Math.floor((cutoff - enter) / ms), 'select grant');
  assert(action === 1 || action === 2);
  assert(action === 1 || wake < cutoff, 'late acquisition');
  assert.equal(action === 1, sample.label === 'timeout');
  assert.equal(cleanup, 0);
  assert(delivered < budget * ms, 'late lookup delivery');
  assert.equal(handoff >= budget * ms, sample.status === 504, 'expiry response');
  assert.equal(sample.phases.length, 9);
  const [currentStart, currentEnd, valueStart, headers, body, verifyStart,
    verifyEnd, insertStart, closeEnd] = sample.phases.map(v => v === -1 ? null : v);
  return {
    dispatch, observed, ready, enter, grantedMs: ticks, cutoff, wake,
    wakeMinusCutoff: wake - cutoff, exceedsLagGate: wake - cutoff > protocol.peakLagLimitMs * ms,
    release, action: action === 1 ? 'drop' : 'transfer',
    settled, delivered, handoff, ack, cleanup,
    currentStart, currentEnd, valueStart, headers, body, verifyStart, verifyEnd, insertStart, closeEnd
  };
}

function separation(pairs) {
  const gaps = label => pairs.filter(p => p.label === label).map(p => p.gap);
  const maxHit = Math.max(...gaps('hit'));
  const minTimeout = Math.min(...gaps('timeout'));
  assert(Number.isFinite(maxHit) && Number.isFinite(minTimeout));
  return {
    compared: pairs.length, maxHit, minTimeout,
    mismatches: pairs.filter(p => (p.gap < protocol.wait.capMs ? 'hit' : 'timeout') !== p.label).length
  };
}

function review(root) {
  const plan = pinned(root, 'plan.json');
  const { rows, events } = pinned(root, 'live3/measurements.json');
  const report = pinned(root, 'live3/report.json');
  const identity = pinned(root, 'live3/identity.json');
  assert.equal(identity.source, historical.pulse);
  assert.equal(identity.manifest, historical.pack);
  assert.equal(identity.digest, historical.receipt);
  assert.deepEqual(identity.fixtures.find(f => f.name === historical.fixture.name), historical.fixture);
  assert.deepEqual(pinned(root, 'live3/helpers.json'), historical.helpers);
  for (const budget of protocol.budgetsMs) {
    const version = historical.versions[budget];
    assert.equal(identity.appPins[budget], version.application);
    assert.equal(identity.probePins[budget].sha256, version.probe);
    assert.equal(identity.probePins[budget].sourceSha256, version.probeSource);
  }
  assert.equal(report.trials, protocol.trialsPerArm);
  assert.equal(report.responses, protocol.responsesPerArm);
  assert.deepEqual(rows.map(r => r.id), plan.map(t => t.id));
  assert.deepEqual(report.failures.map(f => f.id), Object.keys(findings));
  const traces = [], misses = [], pairs = { bounded: [], probe: [] };
  let uninstrumented = 0;
  for (const row of rows.filter(r => r.cold)) {
    const { id, kind, edge, budget, mode, held } = row;
    const receipts = (op, client) => events[id].filter(e => e.op === op && e.client === client)
      .map(e => e.at).sort((a, b) => a - b);
    const values = receipts('value', 'xx');
    const [verify] = receipts('verify', '00');
    const relative = at => at == null ? null : at - values[0];
    const samples = [];
    for (const wave of ['cold', 'recovery', 'warm']) {
      for (const s of row[wave]) {
        const guestNs = inspect(kind, budget, s);
        if (guestNs) traces.push(guestNs);
        else uninstrumented++;
        const [current] = receipts('current', String(s.index).padStart(2, '0'));
        const { index, status, label, offset, ms: elapsed } = s;
        // Match the prior analysis population. Never substitute receipt
        // times for wait duration or use a prediction to regrade a trial.
        if (wave === 'cold' && index > 0 && ['prompt', 'slow', '4028'].includes(mode)
            && !(mode === '4028' && index === 1) && row.cold[0].label === 'filled'
            && values.length === 1) {
          assert(Number.isFinite(verify - current));
          pairs[kind].push({ label, gap: verify - current });
        }
        samples.push({ wave, index, status, label, driverOffsetMs: offset, elapsedMs: elapsed,
          currentFromValueMs: relative(current), guestNs });
      }
    }
    if (findings[id]) {
      misses.push({ id, kind, edge, budget, mode, held, finding: findings[id],
        originFromValueMs: { reads: values.map(relative), verify: relative(verify),
          barriers: receipts('barrier', '00').map(relative), releases: receipts('released', 'xx').map(relative),
          pending: receipts('pending', '01').map(relative), acks: receipts('ack', '01').map(relative),
          denials: receipts('denial', '01').map(relative) },
        samples });
    }
  }
  assert.equal(misses.length, report.failures.length);
  return { report, timing: { uninstrumented, probes: traces.length,
    drops: traces.filter(t => t.action === 'drop').length,
    transfers: traces.filter(t => t.action === 'transfer').length,
    lagMisses: traces.filter(t => t.exceedsLagGate).length,
    peakWakeLagNs: Math.max(0, ...traces.map(t => t.wakeMinusCutoff)) },
    receiptGapMs: { bounded: separation(pairs.bounded), probe: separation(pairs.probe) }, misses };
}

if (require.main === module) {
  try {
    assert.equal(process.argv.length, 3, 'Supply the extracted CACHE-05B archive root');
    const result = review(process.argv[2]);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.report.status === 'blocked' ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = { inspect, review, separation };

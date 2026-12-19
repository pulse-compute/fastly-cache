'use strict';

// Transform only FCQ-00's pinned probe copies. Preserve both the provider's
// clock samples and independent samples bracketing the blocking host calls.
const assert = require('node:assert/strict');

const fields = [
  'budgetMs', 'dispatch', 'cutoffNs', 'observed', 'readiness', 'acknowledged', 'ackEnd',
  'enter', 'granted', 'selectStart', 'wake', 'selectStatus', 'selected', 'decision',
  'releaseStart', 'releaseAt', 'transfer', 'releaseStatus', 'cleanupAt', 'cleanupFailed',
  'settled', 'delivered', 'phaseInitial', 'phaseAuthorized', 'phaseValue', 'phaseHeaders',
  'phaseBody', 'phaseVerify', 'phaseVerified', 'phaseInsert', 'phaseClosed', 'handoff'
];

function instrument(source, arm, budget) {
  assert(['historical', 'standalone'].includes(arm) && [1000, 2000].includes(budget));
  const prefix = arm === 'historical' ? '__fixture_' : '__fastly_cache_';
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, 'Unexpected probe site: ' + anchor);
    source = source.replace(anchor, () => replacement);
  }
  function after(anchor, statement) { replace(anchor, anchor + '\n  ' + statement); }
  function before(anchor, statement) { replace(anchor, statement + '\n  ' + anchor); }

  // The diagnostic origin assigns an isolated namespace. Only the designated
  // pending reader can notify it. The marker consumes the original allowance.
  replace('if (a0.text.includes(":revoke:")) {',
    'if (!a0.text.startsWith("fcq01:")) return 0\n      if (a0.text.includes(":revoke:") || a0.text.includes(":prompt:")) {');
  replace('if (readiness == 0 && signal.length) acknowledged = notifyPending()',
    'if (readiness == 0 && signal.length) { acknowledged = notifyPending(); ackEnd = stamp() }');
  after('__pulse_returning_cutoff = start + allowance', 'cutoffNs = __pulse_returning_cutoff - probeStart');
  after('enter = __request_last_clock - probeStart; granted = ticks', 'selectStart = stamp()');
  after('wake = stamp()', 'selectStatus = status; selected = __pulse_returning_ready[0]');
  after('const outcome = pulseReturningWait(pending)', 'decision = __request_last_clock - probeStart');
  before('const closed = pulseReturningCleanup(' + prefix + 'lookup_close_busy(pending))', 'releaseStart = stamp()');
  after('releaseAt = stamp(); transfer = 1', 'releaseStatus = closed');
  const wait = prefix + 'lookup_cache_busy_handle_wait(pending, ptr+16)';
  replace('if (' + wait + ' != 0) return failure("lookup")\n  releaseAt = stamp(); transfer = 2',
    'releaseStart = stamp()\n  releaseStatus = ' + wait +
    '\n  releaseAt = stamp(); transfer = 2\n  if (releaseStatus != 0) return failure("lookup")');
  after('function pulseReturningCleanup(status: i32): i32 {', 'cleanupAt = stamp()');

  // The old "settled" sample preceded ready_effect. Observe actual ticket
  // consumption and accepted delivery for lookup only, never a later mutation.
  replace('if (dispatch >= 0 && settled < 0) settled = stamp()', '');
  after('unchecked(__pulse_invocation_tickets[index] = 0)', 'if (index == 3) settled = stamp()');
  replace('if (accepted && __pulse_returning_delivering && delivered < 0)',
    'if (effect == 3 && accepted && __pulse_returning_delivering && delivered < 0)');
  assert(source.includes('if (effectIndex == 3) result = ' + prefix + 'lookup_dispatch(args)'));

  // Emit only numeric fields. Never emit the scored probe headers.
  replace('recordPhases(responseHandle); recordProbe(responseHandle);', 'recordDiagnostic(responseHandle);');
  const start = source.indexOf('function recordProbe(');
  const phases = source.indexOf('let phaseInitial:');
  const end = source.indexOf('function recordPhases(');
  assert(start > 0 && phases > start && end > phases);
  return source.slice(0, start) + source.slice(phases, end) + `
let cutoffNs: i64 = -1, ackEnd: i64 = -1, selectStart: i64 = -1
let decision: i64 = -1, releaseStart: i64 = -1, cleanupAt: i64 = -1
let selectStatus: i32 = -1, selected: i32 = -2, releaseStatus: i32 = -1
function recordDiagnostic(h: i32): void {
  const budgetMs: i32 = ${budget}
  const cleanupFailed = pulse_fastly_returning_cleanup_failed()
  const handoff = stamp()
  const data = ${fields.map(name => name + '.toString()').join(' + "," +\n    ')}
  const name = String.UTF8.encode("x-fcq-01"), value = String.UTF8.encode(data)
  fastly_http_resp_header_append(h, changetype<usize>(name), name.byteLength, changetype<usize>(value), value.byteLength)
}
`;
}
module.exports = { fields, instrument };

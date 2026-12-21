// FC-R2. Test-only reference decisions, never a runtime or source of authority.
// The harness supplies normalized observations from an admitted operation.
// All time inputs are exact bigint nanoseconds on the original monotonic clock.
const positive = n => typeof n === 'bigint' && n > 0n;

function live(sample) {
  if (!sample) return false;
  const { deadline, now, previous } = sample;
  return positive(deadline) && typeof previous === 'bigint' && previous >= 0n &&
    typeof now === 'bigint' && previous <= now && now < deadline;
}

// The caller has already spent any time needed to settle the waiter and
// recheck access. This last check belongs immediately before origin dispatch.
export function originPlan(sample, limits, owner) {
  if (!live(sample) || !limits || typeof owner !== 'boolean') return null;
  const { origin, verify, final, send, settle } = limits;
  const phases = [origin, verify, final, send];
  if (owner) phases.push(settle);
  if (!phases.every(positive)) return null;
  const need = phases.reduce((sum, ns) => sum + ns, 0n);
  if (sample.deadline - sample.now <= need) return null;
  return { stop: sample.now + origin, reserve: need - origin };
}

// A synthetic request describes facts at the decision points, never text,
// tokens, raw keys or claims. The result is the expected ordered work trace.
// Unavailable means the reader's controlled failure while the request is live.
export function expectedRead(r) {
  const steps = [];
  const end = result => [...steps, result];
  const fence = value => ['denied', 'changed'].includes(value) ? value : 'unavailable';
  if (r.admission !== 'current') return end(fence(r.admission));
  if (r.unchanged) return end(r.final === 'current' ? 'not-modified' : fence(r.final));
  steps.push('lookup');
  if (r.aborted) return end('terminated');
  if (!live(r.clock)) return end('expired');
  const owner = r.lookup === 'miss';
  const stop = result => {
    if (owner) {
      steps.push('cancel');
      if (r.cancel === 'unknown') steps.push('uncertain');
    }
    return end(result);
  };
  const soft = r.lookup === 'timeout' || r.lookup === 'skipped';
  if (r.clean !== true) return stop('unavailable');
  if (soft && r.mode === 'optional') return end(r.final === 'current' ? 'omit' : fence(r.final));
  if (r.mode !== 'required') throw new Error('Outside the required-reader profile');
  if (r.current !== 'current') return stop(fence(r.current));
  if (r.lookup === 'hit') {
    steps.push('verify');
    if (r.valid !== true) return end('unavailable');
  } else {
    if (!owner && !soft && r.lookup !== 'bypass') return end('unavailable');
    if (r.permitted !== true || r.attempts !== 0) return stop('unavailable');
    const plan = originPlan(r.clock, r.limits, owner);
    if (!plan) return stop('unavailable');
    steps.push(owner ? 'owner-get' : soft ? 'fallback-get' : 'bypass-get');
    // Suppress late results even if the host could not interrupt the read.
    if (typeof r.returned !== 'bigint' || r.returned < r.clock.now || r.returned >= r.clock.deadline)
      return end('expired');
    if (r.returned >= plan.stop || r.found !== true) return stop('unavailable');
    steps.push('verify');
    if (r.valid !== true) return stop('unavailable');
    if (owner) {
      if (r.expiredBeforeFill) return end('expired');
      if (r.beforeFill !== 'current') return stop(fence(r.beforeFill));
      steps.push('fill');
      // Publication never proves the response is still authorized. There
      // is no second settlement even if the first result was uncertain.
      if (!['filled', 'bypass', 'not-written', 'committed', 'unknown'].includes(r.write))
        return end('unavailable');
    }
  }
  steps.push('recheck');
  if (r.disconnected) return end('terminated');
  if (r.expired) return end('expired');
  return end(r.final === 'current' ? 'serve' : fence(r.final));
}

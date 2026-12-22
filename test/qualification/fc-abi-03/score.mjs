// Count HTTP outcomes, independently of object-local counters. Allow only
// the reviewed sample fields to leave the private service journal.
import assert from 'node:assert/strict';

export function score(samples) {
  assert.equal(samples.length, 12);
  assert.equal(new Set(samples.map(s => s.id)).size, samples.length);
  const windows = ['0', '120000000000'];
  let hits = 0;
  for (const [i, s] of samples.entries()) {
    const version = i < 6 ? 1 : 2;
    assert.equal(s.version, version);
    assert.match(s.id, /^[a-f0-9]{16}$/);
    for (const label of [s.pop, s.region]) assert.match(label, /^[A-Za-z0-9_-]{1,32}$/);
    const fields = ['id', 'version', 'outcome', 'pop', 'region'];
    if (s.outcome === 'hit') {
      fields.push('hits', 'staleWhileRevalidateNs');
      assert.match(s.hits, /^(0|[1-9][0-9]{0,19})$/);
      assert(BigInt(s.hits) < (1n << 64n));
      assert.equal(s.staleWhileRevalidateNs, windows[version - 1]);
      hits++;
    } else assert.equal(s.outcome, 'filled');
    assert.deepEqual(Object.keys(s).sort(), fields.sort());
  }
  for (const version of [1, 2]) {
    const outcomes = samples.filter(s => s.version === version).map(s => s.outcome);
    assert.equal(outcomes[0], 'filled');
    assert(outcomes.includes('hit'));
  }
  return { requests: samples.length, hits, fills: samples.length - hits, hitRate: hits / samples.length };
}

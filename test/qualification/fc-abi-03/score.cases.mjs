import assert from 'node:assert/strict';
import test from 'node:test';
import { score } from './score.mjs';
import evidence from './evidence.json' with { type: 'json' };

const { reader, writerFixture, hosted } = evidence;
test('FC-ABI-03 replays two hosted windows with the installed inspection contributions', () => {
  assert.equal(hosted.retired, true);
  assert.deepEqual(hosted.wasm, [reader.builds.inspect.sha256, writerFixture.builds.inspectRequired.sha256]);
  for (const profile of ['inspect', 'inspectRequired']) {
    assert.equal(reader.builds[profile].lookup, writerFixture.builds[profile].lookup);
    assert.notEqual(reader.builds[profile].grant, writerFixture.builds[profile].grant);
  }
  assert.deepEqual(score(hosted.samples), hosted.summary);
});

test('FC-ABI-03 scores request outcomes independently of counters and location', () => {
  const samples = structuredClone(hosted.samples);
  for (const s of samples) {
    s.pop = s.region = 'unknown';
    if (s.outcome === 'hit') s.hits = s.version === 1 ? '0' : '18446744073709551615';
  }
  assert.deepEqual(score(samples), hosted.summary);
});

test('FC-ABI-03 rejects duplicate IDs, missing readings, wrong units and extra fields', () => {
  for (const patch of [{ id: hosted.samples[0].id }, { hits: '' }, { hits: '18446744073709551616' },
    { hits: 1 }, { staleWhileRevalidateNs: '120' }, { traceId: 'shared' }]) {
    const samples = structuredClone(hosted.samples);
    Object.assign(samples.find(s => s.outcome === 'hit'), patch);
    assert.throws(() => score(samples), assert.AssertionError);
  }
});

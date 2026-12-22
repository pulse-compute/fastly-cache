import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import evidence from './evidence.json' with { type: 'json' };
import { calls, checkSample, decode, summarize } from './matrix.mjs';

test('replay real engine results against the reviewed fixture', () => {
  const source = readFileSync(new URL('probe.as.ts', import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'), evidence.source);
  assert(evidence.verifiedRetirement);
  assert.deepEqual(summarize(evidence.local, evidence.hosted), evidence.summary);
  for (const call of calls) assert(evidence.summary.invocations[call].hosted > 0);
});

test('absence, unsupported operations, no invocation and real unsigned zero remain distinct', () => {
  const read = v => decode({ get_hits: v }, 'get_hits');
  assert.equal(decode({}, 'get_hits'), 'not-called');
  assert.equal(read([5]), 'unsupported');
  assert.equal(read([10]), 'absent');
  for (const value of [0n, 1n, 9007199254740993n, 18446744073709551615n]) {
    assert.equal(read([0, String(value)]), value);
  }
  for (const invalid of [[0], [0, 0], [0, '-1'], [0, '18446744073709551616'], [5, '0'], [1]]) {
    assert.throws(() => read(invalid));
  }
});

test('a stale non-owner cannot update, and no owner means no update evidence', () => {
  const follower = evidence.hosted.find(sample => sample.expired.state === 7);
  assert.equal(checkSample(follower, 'hosted'), false);
  assert.throws(() => summarize(evidence.local, [follower, follower, follower]), /no hosted update/);
  const illegal = structuredClone(follower);
  illegal.expired.transaction_update = [0];
  assert.throws(() => checkSample(illegal, 'hosted'), /operation set/);
});

test('require actual hosted getter values and a fresh read of the updated revision', () => {
  for (const change of [
    sample => { sample.fresh.get_hits = [5]; },
    sample => { sample.fresh.get_stale_while_revalidate_ns = [10]; },
    sample => { sample.expired.transaction_update = [1]; },
    sample => { sample.after.get_user_metadata = [0, 'v1:r1']; },
    sample => { sample.after.body = 'Other'; },
    sample => { sample.after.get_age_ns = sample.after.get_max_age_ns; }
  ]) {
    const sample = structuredClone(evidence.hosted.find(row => row.expired.state === 15));
    change(sample);
    assert.throws(() => checkSample(sample, 'hosted'));
  }
});

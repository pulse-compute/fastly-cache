import assert from 'node:assert/strict';
import test from 'node:test';
import evidence from './evidence.json' with { type: 'json' };
import { checkReader, checkTrials } from './check.mjs';

test('FC-ABI-05 ties hosted versions to the reader and overlap diagnostic', () => {
  const { hosted, builds, diagnostic } = evidence;
  assert.equal(hosted.retired, true);
  assert.deepEqual(hosted.deployed, [builds.lookupRequiredForRefresh.sha256, diagnostic.sha256]);
  checkReader(hosted.reader);
  assert.deepEqual(checkTrials(hosted.trials), hosted.summary);
});

test('FC-ABI-05 rejects double mutation, body rewrite, stale delivery, failed cleanup and stale proof', () => {
  for (const [role, patch] of [['peer', { updates: 1 }], ['peer', { reads: 1 }], ['owner', { writes: 1 }],
    ['owner', { updates: 2 }], ['owner', { outstanding: 1 }], ['owner', { matched: false }],
    ['verify', { same: false }], ['verify', { swr: '120000000000' }], ['verify', { matched: false }]]) {
    const trials = structuredClone(evidence.hosted.trials);
    const race = trials.map(t => t[0]).find(r => r.peer);
    Object.assign(race[role], patch);
    assert.throws(() => checkTrials(trials), assert.AssertionError);
  }
  const trials = structuredClone(evidence.hosted.trials);
  trials.find(t => t[3].owner.before === 'revalidate')[3].owner.after = 'refreshed';
  assert.throws(() => checkTrials(trials), assert.AssertionError);
});

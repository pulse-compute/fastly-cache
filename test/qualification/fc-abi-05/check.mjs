import assert from 'node:assert/strict';

export function checkReader(rows) {
  assert.deepEqual(rows.map(r => r.path), ['seed', ...Array(rows.length - 2).fill('renew'), 'verify']);
  assert.deepEqual(rows.map(r => r.body), ['filled', ...Array(rows.length - 3).fill('bypass'), 'refreshed', 'Featured']);
  const last = rows.at(-1);
  assert.equal(last.window, '30000000000');
  assert.equal(last['max-age'], '60000000000');
  assert.match(last.age, /^\d+$/);
  assert(BigInt(last.age) < BigInt(last['max-age']));
}

export function checkTrials(trials, hosted = true) {
  assert.equal(trials.length, hosted ? 3 : 1);
  const passed = { race: 0, revoke: 0, cancel: 0, fault: 0 };
  let transactions = 0;
  for (const trial of trials) {
    assert.deepEqual(trial.map(row => row.scenario), Object.keys(passed));
    for (const { scenario, seed, owner, peer, verify } of trial) {
      for (const row of [seed, owner, peer, verify].filter(Boolean)) {
        assert.equal(row.outstanding, 0);
        assert.equal(row.closed, row.before === 'timeout' ? 0 : 1);
        assert.equal(row.inserts, Number(row === seed));
        assert.equal(row.writes, Number(row === seed));
        assert.equal(row.reads, Number(row.before === 'hit'));
        assert.equal(row.updates + row.cancels + row.inserts, Number((row.state & 8) !== 0 && row.state >= 0));
        if (row !== owner) assert.equal(row.updates, 0);
        transactions += row.closed;
      }
      assert.equal(seed.after, 'filled');
      assert.equal(owner.reads, 0);
      // A stale non-owner can occur on hosted Compute. Preserve it, without credit.
      if (owner.state === 7) {
        assert.equal(owner.before, 'bypass');
        assert.equal(owner.updates, 0);
        assert.equal(peer, null);
        continue;
      }
      assert.equal(owner.state & 13, 13);
      assert.equal(owner.before, 'revalidate');
      assert(owner.matched && !owner.same);
      assert.equal(owner.max, '1000000000');
      assert(BigInt(owner.age) >= BigInt(owner.max));
      assert.equal(owner.swr, hosted ? '120000000000' : '');
      if (scenario === 'race') {
        assert(peer && (peer.before === 'timeout' || (peer.state === 7 && peer.before === 'bypass')));
        assert.equal(peer.reads + peer.cancels + peer.updates, 0);
      } else assert.equal(peer, null);
      if (scenario === 'race' || scenario === 'fault') {
        assert.equal(owner.updates, 1);
        assert.equal(owner.ack, 0);
        assert.equal(owner.after, scenario === 'race' ? 'refreshed' : 'update-unknown');
        assert.equal(verify.before, 'hit');
        assert.equal(verify.state, 3);
        assert(verify.matched && verify.same);
        assert.equal(verify.max, '60000000000');
        assert.equal(verify.swr, hosted ? '30000000000' : '');
        assert.match(verify.age, /^\d+$/);
        assert(BigInt(verify.age) < 1000000000n);
      } else {
        assert.equal(owner.cancels, 1);
        assert.equal(owner.after, scenario === 'cancel' ? 'cancelled' : 'ineligible');
        assert.equal(verify.reads, 0);
        assert(['revalidate', 'bypass'].includes(verify.before));
      }
      passed[scenario]++;
    }
  }
  for (const total of Object.values(passed)) assert(total > 0);
  return { passed, transactions };
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { cache } from './admission.mjs';
import { checkCacheFreeLock, checkDependencies, checkRelease, stableReport } from './isolation.mjs';

function sample(durationMs, flag = '--optimize') {
  const payload = {
    hostContributions: [],
    build: {
      totalDurationMs: durationMs + 1, compilationDurationMs: durationMs,
      stages: [{ name: 'compile', durationMs }], compilers: [{ flag, durationMs }]
    },
    observations: [{ durationMs: 8 }]
  };
  const value = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { ...payload, evidenceHash: { algorithm: 'sha256', value } };
}

test('the comparison omits only build timings and retains the original measurements', () => {
  const input = sample(42);
  const stable = stableReport(input);
  assert.deepEqual(stable, stableReport(sample(11)));
  assert.equal(stable.observations[0].durationMs, 8);
  assert.equal(input.build.compilers[0].durationMs, 42);
  assert.notDeepEqual(stable, stableReport(sample(42, '--debug')));
});

test('timing changes must be authenticated before comparison', () => {
  const input = sample(42);
  input.build.stages[0].durationMs++;
  assert.throws(() => stableReport(input), assert.AssertionError);
  assert.throws(() => stableReport(sample(-2)), /totalDurationMs/);
});

test('a different Pulse release inventory fails even without a cache package', () => {
  assert.throws(() => checkRelease([{ name: '@pulse-compute/cli' }]), /package set/);
});

for (const id of [cache, '@outside/bounded-cache-fixture']) {
  test(id + ' stays outside Pulse even when optional, bundled or aliased', () => {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      assert.throws(() => checkDependencies({ [field]: { [id]: '*' } }), /references cache/);
      for (const alias of ['npm:' + id, 'npm:' + id + '@*', ' npm:' + id + '@* ']) {
        assert.throws(() => checkDependencies({ [field]: { alias } }), /references cache/);
      }
    }
    for (const field of ['bundleDependencies', 'bundledDependencies']) {
      assert.throws(() => checkDependencies({ [field]: [id] }), /bundles cache/);
    }
    checkDependencies({ dependencies: { alias: 'npm:' + id + '-other@*' } });
  });

  test('cache-free lock excludes nested and renamed copies of ' + id, () => {
    for (const entry of [
      { ['node_modules/dep/node_modules/' + id]: {} },
      { 'node_modules/alias': { name: id } }
    ]) assert.throws(() => checkCacheFreeLock(entry), /unexpected cache package/);
    checkCacheFreeLock({ ['node_modules/' + id + '-other']: {} });
  });
}

import assert from 'node:assert/strict';
import test from 'node:test';
import baseline from './baseline.json' with { type: 'json' };
import { coverage, importsByModule, parseWitx } from './inventory.mjs';

test('the installed union is nine distinct Core calls with real Viceroy paths', () => {
  const result = coverage(baseline);
  assert.deepEqual(result, baseline.summary);
  assert.deepEqual([result.implemented, result.adjusted, result.full], [9, 18, 29]);
  assert.deepEqual(result.exercised.close_busy, ['timeout']);
  assert.deepEqual(result.exercised.transaction_cancel, ['cancelled']);
  assert.equal(baseline.scenarios.reduce((n, s) => n + s.results.length, 0), 35);
  assert.equal(result.hosted, 'not measured');
});

test('the two unmodified readers retain separate grants, budgets and wait caps', () => {
  const { builds, grants } = baseline;
  for (const [id, cap, budget] of [['optional', 150, 1000], ['required', 1000, 4000]]) {
    const b = builds[id];
    assert.deepEqual([b.capMs, b.budgetMs, b.reserveMs], [cap, budget, 250]);
    assert.equal(b.grant, grants[id === 'optional' ? 'lookup' : 'lookupRequired']['lookup+fill']);
  }
  assert.notEqual(builds.optional.grant, builds.required.grant);
  assert.equal(builds.optional.importSet, builds.required.importSet);
});

test('the ABI denominator rejects omissions, additions and duplicate substitutions', () => {
  const witx = names => '(module $fastly_cache\n' +
    names.map(name => '(@interface func (export "' + name + '"))').join('\n') + ')';
  const names = baseline.abi;
  assert.deepEqual(parseWitx(witx(names)), names);
  for (const changed of [names.slice(1), [...names, 'other'], [...names.slice(1), names[1]]]) {
    assert.throws(() => parseWitx(witx(changed)), /Core ABI drift/);
  }
});

test('identity includes module, and each module/name may occur only once per binary', () => {
  const entry = { module: 'fastly_cache', name: 'close', kind: 'function' };
  const imports = importsByModule([entry, { ...entry, module: 'fastly_http_body' }]);
  assert.deepEqual(imports, { fastly_cache: ['close'], fastly_http_body: ['close'] });
  assert.throws(() => importsByModule([entry, entry]), /duplicate import/);
});

test('one build cannot hide missing, extra or duplicated imports in another', () => {
  for (const change of [a => a.pop(), a => a.push('get_hits'), a => a.push(a[0])]) {
    const data = structuredClone(baseline);
    change(data.importSets.cancel.fastly_cache);
    assert.throws(() => coverage(data), /import drift/);
  }
});

test('imports, a missing wait path or an incorrect response cannot earn credit', () => {
  const data = structuredClone(baseline);
  data.callsByPath.timeout.pop();
  assert.throws(() => coverage(data), /execution path drift/);
  const missing = structuredClone(baseline);
  missing.scenarios = missing.scenarios.filter(s => s.id !== 'required-gate');
  assert.throws(() => coverage(missing), /missing scenario/);
  const wrong = structuredClone(baseline);
  wrong.scenarios.find(s => s.id === 'required-skip').results[0][1] = 200;
  assert.throws(() => coverage(wrong), /response drift/);
});

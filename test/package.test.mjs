import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import './required-read.cases.mjs';
import './qualification/support.cases.mjs';
import './qualification/fc-abi-03/score.cases.mjs';
import './qualification/fc-abi-05/check.cases.mjs';
import './qualification/fc-g1/verify.cases.mjs';
import './qualification/fc-g2/review.cases.cjs';
import './qualification/fc-g3/review.cases.cjs';
import ts from 'typescript';
import * as api from '@pulse-compute/fastly-cache';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const contract = require('../pulse.package.json');
const manifest = require('../pulsewasm.manifest.cjs');
const definitions = require('../definitions.cjs');
const { build } = require('../builder.cjs');

test('package, contract, lowerer and named exports agree', () => {
  assert.equal(pkg.name, '@pulse-compute/fastly-cache');
  assert.equal(contract.contractId, 'pulse.fastly-cache');
  assert.equal(manifest.contractId, contract.contractId);
  for (const name of [contract.npmPackage, contract.authoring.import, contract.targets.native.lowerableSubpath,
    manifest.lowerableSubpath, manifest.compiler.builderOwner]) assert.equal(name, pkg.name);
  assert.deepEqual(contract.authoring.symbols, ['lookup', 'lookupRequired', 'inspect', 'inspectRequired', 'lookupForRefresh', 'lookupRequiredForRefresh', 'refresh', 'fill', 'fillWithMetadata', 'cancel']);
  assert.deepEqual(Object.keys(api), ['cancel', 'fill', 'fillWithMetadata', 'inspect', 'inspectRequired', 'lookup', 'lookupForRefresh', 'lookupRequired', 'lookupRequiredForRefresh', 'refresh']);
  assert.deepEqual(Object.keys(definitions), contract.authoring.symbols);
  assert.equal(contract.targets.javascript.status, 'unsupported');
  assert.equal(pkg.private, true);
});

test('JavaScript fails closed for every operation', () => {
  for (const operation of Object.values(api)) assert.throws(() => operation(), /PULSE_HOST_EXTENSION_TARGET/);
});

test('the asynchronous lookup owns a bounded wait and only misses carry a claim', () => {
  const { lookup, fill, cancel } = definitions;
  assert.deepEqual(lookup.wait, { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 });
  assert.deepEqual(definitions.lookupRequired, { ...lookup, wait: { ...lookup.wait, capMs: 1000 } });
  assert.equal(lookup.imports[0].name, 'transaction_lookup_async');
  assert.deepEqual(lookup.variants.map(v => v.status), ['hit', 'miss', 'bypass', 'error', 'timeout', 'skipped']);
  assert.deepEqual(lookup.variants.filter(v => v.fields.some(f => f.name === 'claim')).map(v => v.status), ['miss']);
  for (const op of [fill, cancel]) {
    assert.deepEqual(op.inputs[1], { name: 'claim', type: 'string', from: 'lookup', field: 'claim' });
    assert.equal(op.wait, undefined);
  }
});

test('only inspection hits extend the contract and only inspection selects freshness getters', () => {
  for (const [name, plain] of [['inspect', 'lookup'], ['inspectRequired', 'lookupRequired']]) {
    const selected = definitions[name];
    const original = definitions[plain];
    assert.equal(selected.operation, 'lookup');
    assert.deepEqual(selected.wait, original.wait);
    assert.deepEqual(selected.variants.slice(1), original.variants.slice(1));
    assert.equal(selected.variants[0].status, 'hit');
    assert.deepEqual(selected.variants[0].fields, ['text', 'ageNs', 'maxAgeNs', 'remainingNs', 'hits', 'staleWhileRevalidateNs', 'revision', 'validator']
      .map(name => ({ name, type: 'string' })));
    assert.deepEqual(selected.imports, [...original.imports, ...['get_age_ns', 'get_max_age_ns', 'get_hits',
      'get_stale_while_revalidate_ns', 'get_user_metadata'].map(name => ({ module: 'fastly_cache', name,
      parameters: Array(name === 'get_user_metadata' ? 4 : 2).fill('i32'), results: ['i32'] }))]);
  }
});

function compile(body) {
  const sourceFile = ts.createSourceFile('handler.ts',
    "import { lookup as read } from '@pulse-compute/fastly-cache';\n" + body, ts.ScriptTarget.Latest, true);
  return build({ typescript: ts, sourceFile });
}

test('shadowed imports stay ordinary calls', () => {
  const result = compile("async function run(ctx, read) { const x = await read(ctx, 'key'); }");
  assert.deepEqual(result.canonicalEffects, []);
  assert.deepEqual(result.realizationArtifacts, []);
  assert.equal(result.hasErrors, false);
});

test('unbound results, optional calls and foreign contexts receive source diagnostics', () => {
  for (const call of ["return await read(ctx, 'key')", "const a = read(ctx, 'key')",
    "const a = await read(other, 'key')", "const a = await read?.(ctx, 'key')"]) {
    const result = compile('async function run(ctx, other) { ' + call + '; }');
    assert.equal(result.diagnostics[0].code, 'PULSE_HOST_EXTENSION_PLACEMENT');
    assert.equal(result.diagnostics[0].loc.start.line, 2);
    assert.deepEqual(result.canonicalEffects, []);
  }
});

test('the type surface rejects fabricated claims and claims on timeout', () => {
  const program = ts.createProgram(['test/types.ts'], {
    strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

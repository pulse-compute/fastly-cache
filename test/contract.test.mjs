import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import ts from 'typescript';

if (!process.env.PULSE_SOURCE) throw new Error('Set PULSE_SOURCE to the Pulse checkout described in README.md.');
const contracts = resolve(process.env.PULSE_SOURCE, 'wasm/packages/contracts');
const dir = mkdtempSync(join(tmpdir(), 'fastly-cache-consumer-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, npm_config_offline: 'true' } });
const [tarball] = JSON.parse(npm(process.cwd(), 'pack', '--ignore-scripts', '--json', '--pack-destination', dir));
writeFileSync(join(dir, 'package.json'), '{"private":true}');
npm(dir, 'install', '--ignore-scripts', '--no-audit', '--no-fund', './' + tarball.filename);
const scope = join(dir, 'node_modules/@pulse-compute');
symlinkSync(contracts, join(scope, 'wasm-contracts'), 'junction');
const root = join(scope, 'fastly-cache');
const require = createRequire(join(root, 'index.js'));
const contract = require('./pulse.package.json');
const manifest = require('./pulsewasm.manifest.cjs');
const { hostExtensions: host } = require('@pulse-compute/wasm-contracts/provider/toolchain');
const compiler = require(manifest.compiler.entry);
const lower = code => compiler.build({ typescript: ts,
  sourceFile: ts.createSourceFile('handler.ts', code, ts.ScriptTarget.Latest, true) });
const operations = ['lookup', 'fill', 'cancel'].map(name => compiler.contribution(name));
const grants = JSON.parse(readFileSync(new URL('./lookup-grants.json', import.meta.url)));

test('the installed package contains only the declared source and documentation', () => {
  const expected = ['LICENSE', 'NOTICE', 'README.md', 'package.json', 'index.d.ts', 'index.js',
    'pulse.package.json', 'pulsewasm.manifest.cjs', 'builder.cjs', 'definitions.cjs', 'support.as.ts',
    'runtime/lookup.as.ts', 'runtime/metadata.as.ts', 'runtime/refresh.as.ts', 'runtime/owner.as.ts', 'runtime/inspect.as.ts', 'runtime/fill.as.ts', 'runtime/cancel.as.ts'];
  assert.deepEqual(tarball.files.map(f => f.path).sort(), expected.sort());
});

test('the Pulse carrier accepts the complete bounded set and checks operation ownership', () => {
  const normalized = host.normalizeArtifacts(operations, contract);
  const rows = normalized.map(a => a.data);
  host.returning.checkSet(rows);
  assert.equal(rows[0].target.targetId, 'fastly-compute-native');
  assert.deepEqual(host.returning.waitImports(rows, { returningWait: 'bounded-wait.v1' }).map(i => i.name),
    ['select', 'clock_time_get']);
  assert.throws(() => host.returning.waitImports(rows, {}), { code: 'PULSE_HOST_EXTENSION_TARGET' });
  assert.throws(() => host.normalizeArtifacts(operations, { ...contract, contractId: 'wrong' }),
    { code: 'PULSE_HOST_EXTENSION_OWNER' });
  const modified = structuredClone(operations);
  modified[0].data.runtime += '\n';
  assert.throws(() => host.normalizeArtifacts(modified, contract), { code: 'PULSE_HOST_EXTENSION_SOURCE' });
  assert.throws(() => host.returning.checkSet(rows.slice(1)), { code: 'PULSE_HOST_EXTENSION_PLACEMENT' });
});

test('reader examples lower only the selected cache operations', () => {
  for (const example of ['optional', 'required', 'observed', 'inspect']) {
    const expected = example === 'observed' ? ['lookup', 'cancel', 'fill'] : ['lookup', 'fill'];
    const source = readFileSync(new URL('../examples/' + example + '.ts', import.meta.url), 'utf8');
    const result = lower(source);
    assert.deepEqual(result.diagnostics, []);
    const verified = host.normalizeArtifacts(result.realizationArtifacts, contract);
    assert.deepEqual(verified.map(a => a.data.operation), expected);
    assert.equal(verified[0].data.definition.wait.capMs, ['optional', 'inspect'].includes(example) ? 150 : 1000);
    host.returning.checkSet(verified.map(a => a.data));
    host.returning.checkPackageEffects(result.canonicalEffects, verified);
    assert.deepEqual(result.canonicalEffects.map(e => e.operation), expected);
  }
});

test('a named alias can cancel a miss without granting insertion', () => {
  const result = lower(`import { lookup as read, cancel as release } from '@pulse-compute/fastly-cache';
    async function run(ctx, key) {
      const r = await read(ctx, key);
      if (r.status === 'miss') { const done = await release(ctx, key, r.claim); }
    }`);
  assert.deepEqual(result.diagnostics, []);
  const verified = host.normalizeArtifacts(result.realizationArtifacts, contract);
  assert.deepEqual(verified.map(a => a.data.operation), ['lookup', 'cancel']);
  host.returning.checkSet(verified.map(a => a.data));
  host.returning.checkPackageEffects(result.canonicalEffects, verified);
});

test('each selected profile and operation set has an independent reviewed grant', () => {
  assert.deepEqual(Object.keys(grants).sort(), ['inspect', 'inspectRequired', 'lookup', 'lookupRequired']);
  assert.equal(new Set(Object.values(grants).flatMap(Object.values)).size, 24);
  for (const [name, pins] of Object.entries(grants)) {
    assert.deepEqual(Object.keys(pins).sort(), ['lookup', 'lookup+cancel', 'lookup+fill', 'lookup+fill+cancel',
      'lookup+fillWithMetadata', 'lookup+fillWithMetadata+cancel']);
    for (const [set, pin] of Object.entries(pins)) {
      const ops = set.split('+');
      const result = lower(`import { ${name} as read, fill, fillWithMetadata, cancel } from '@pulse-compute/fastly-cache';
        async function run(ctx, key, publish) {
          const r = await read(ctx, key);
          if (r.status === 'miss') {
            ${ops.includes('fill') ? "if (publish) { const saved = await fill(ctx, key, r.claim, 'text', 30); return saved; }" : ''}
            ${ops.includes('fillWithMetadata') ? "if (publish) { const saved = await fillWithMetadata(ctx, key, r.claim, 'text', 30, 'r1', 'v', 0); return saved; }" : ''}
            ${ops.includes('cancel') ? 'const stopped = await cancel(ctx, key, r.claim);' : ''}
          }
        }`);
      assert.deepEqual(result.diagnostics, []);
      const verified = host.normalizeArtifacts(result.realizationArtifacts, contract);
      assert.deepEqual(verified.map(a => a.data.operation), ops.map(op => op === 'fillWithMetadata' ? 'fill' : op));
      host.returning.checkSet(verified.map(a => a.data));
      host.returning.checkPackageEffects(result.canonicalEffects, verified);
      const policy = host.composeImportPolicy([], verified);
      assert.equal(host.returning.grant(policy.contributions), pin, name + ' ' + set);
    }
  }
});

test('only called profiles select a grant, including repeated aliases', () => {
  const result = lower(`import { lookup, lookupRequired as a, lookupRequired as b } from '@pulse-compute/fastly-cache';
    async function run(ctx, key, flag) {
      if (flag) { const first = await a(ctx, key); return first; }
      const other = await b(ctx, key); return other;
    }`);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.canonicalEffects.map(e => e.operation), ['lookup', 'lookup']);
  const selected = host.normalizeArtifacts(result.realizationArtifacts, contract);
  assert.equal(selected.length, 1);
  assert.equal(host.returning.grant(host.composeImportPolicy([], selected).contributions), grants.lookupRequired.lookup);
});

test('a handler cannot silently change profiles by mixing calls in either order', () => {
  for (const first of Object.keys(grants)) for (const second of Object.keys(grants)) {
    if (first === second) continue;
    const result = lower(`import { ${first} as a, ${second} as b } from '@pulse-compute/fastly-cache';
      async function run(ctx, key, flag) {
        if (flag) { const x = await a(ctx, key); return x; }
        const y = await b(ctx, key); return y;
      }`);
    assert.equal(result.hasErrors, true);
    assert.equal(result.diagnostics[0].code, 'PULSE_HOST_EXTENSION_CONFLICT');
  }
});

test('FC-ABI-01 opt-in declaration shapes fit returning.v1 and require independent grants', async () => {
  const { proposed } = await import('./qualification/fc-abi-01/contract.mjs');
  // A declaration-only fixture exercises normalization, never a deployable grant.
  function proposedArtifact(name) {
    const def = proposed[name];
    const entry = '__fastly_cache_' + def.operation;
    const data = host.returning.binding(def, entry, '// FC-ABI-01 declaration test only');
    return { ...operations[0], id: contract.npmPackage + ':' + def.operation, data };
  }
  const pins = new Set(Object.values(grants).flatMap(Object.values));
  for (const name of ['inspect', 'inspectRequired', 'lookupForRefresh', 'lookupRequiredForRefresh']) {
    const artifacts = [proposedArtifact(name), proposedArtifact('fillWithMetadata'), compiler.contribution('cancel')];
    if (name.endsWith('ForRefresh')) artifacts.push(proposedArtifact('refresh'));
    const verified = host.normalizeArtifacts(artifacts, contract);
    const rows = verified.map(a => a.data);
    host.returning.checkSet(rows);
    const imports = rows.flatMap(r => r.imports.map(i => i.name));
    assert.equal(imports.includes('transaction_update'), name.endsWith('ForRefresh'));
    assert.equal(new Set(imports).size, name.endsWith('ForRefresh') ? 15 : 14);
    assert.equal(rows[0].definition.wait.capMs, name.includes('Required') ? 1000 : 150);
    assert.equal(rows[0].definition.wait.reserveMs, 250);
    const pin = host.returning.grant(host.composeImportPolicy([], verified).contributions);
    assert(!pins.has(pin));
    pins.add(pin);
  }
  assert.throws(() => host.returning.checkSet([proposedArtifact('refresh').data]),
    { code: 'PULSE_HOST_EXTENSION_PLACEMENT' });
});

test('metadata and ordinary fills cannot be mixed under one grant', () => {
  const ordinary = "const a = await fill(ctx, key, claim, 'text', 30);";
  const metadata = "const b = await fillWithMetadata(ctx, key, claim, 'text', 30, 'r1', 'token', 120);";
  for (const calls of [ordinary + metadata, metadata + ordinary]) {
    const lowered = lower(`import { fill, fillWithMetadata } from '@pulse-compute/fastly-cache';
      async function run(ctx, key, claim) { ${calls} }`);
    assert.equal(lowered.hasErrors, true);
    assert.equal(lowered.diagnostics[0].code, 'PULSE_HOST_EXTENSION_CONFLICT');
  }
});

test('FC-ABI-04 adds no operation or hostcall to the writer', () => {
  const { data: plain } = compiler.contribution('fill');
  const { data: writer } = compiler.contribution('fillWithMetadata');
  assert.equal(writer.operation, 'fill');
  assert.deepEqual(writer.imports, plain.imports);
  assert.deepEqual(writer.definition.inputs.slice(0, 4), plain.definition.inputs);
  assert.deepEqual(writer.definition.inputs.slice(4).map(i => i.name),
    ['revision', 'validator', 'staleWhileRevalidateSeconds']);
  assert.notEqual(writer.definition.runtimeSha256, plain.definition.runtimeSha256);
});

test('refresh requires an owner lookup and has independent pins for every selected set', () => {
  const profiles = JSON.parse(readFileSync(new URL('./refresh-grants.json', import.meta.url)));
  const all = new Set(Object.values(grants).flatMap(Object.values));
  for (const name of [...Object.keys(grants), ...Object.keys(profiles)]) {
    const result = lower(`import { ${name} as read, refresh } from '@pulse-compute/fastly-cache';
      async function run(ctx, key) {
        const r = await read(ctx, key);
        const done = await refresh(ctx, key, r.claim, 60, 'r1', 'v', 30, true);
      }`);
    if (!profiles[name]) {
      assert.equal(result.diagnostics[0].code, 'PULSE_HOST_EXTENSION_PLACEMENT');
      continue;
    }
    assert.deepEqual(result.diagnostics, []);
    for (const [set, pin] of Object.entries(profiles[name])) {
      const selected = set.split('+');
      selected[0] = name;
      const rows = host.normalizeArtifacts(selected.map(op => compiler.contribution(op, true)), contract);
      host.returning.checkSet(rows.map(a => a.data));
      assert.equal(host.returning.grant(host.composeImportPolicy([], rows).contributions), pin);
      assert.equal(rows.some(a => a.data.imports.some(i => i.name === 'transaction_update')), selected.includes('refresh'));
      assert(!all.has(pin));
      all.add(pin);
    }
  }
  assert.equal(all.size, 48);
});

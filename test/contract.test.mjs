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
const operations = contract.authoring.symbols.map(name => compiler.contribution(name));

test('the installed package contains only the declared source and documentation', () => {
  const expected = ['LICENSE', 'NOTICE', 'README.md', 'package.json', 'index.d.ts', 'index.js',
    'pulse.package.json', 'pulsewasm.manifest.cjs', 'builder.cjs', 'definitions.cjs', 'support.as.ts',
    'runtime/lookup.as.ts', 'runtime/fill.as.ts', 'runtime/cancel.as.ts'];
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

test('both examples lower with only the two referenced operations', () => {
  for (const example of ['optional', 'required']) {
    const source = readFileSync(new URL('../examples/' + example + '.ts', import.meta.url), 'utf8');
    const result = lower(source);
    assert.deepEqual(result.diagnostics, []);
    const verified = host.normalizeArtifacts(result.realizationArtifacts, contract);
    assert.deepEqual(verified.map(a => a.data.operation), ['lookup', 'fill']);
    host.returning.checkSet(verified.map(a => a.data));
    host.returning.checkPackageEffects(result.canonicalEffects, verified);
    assert.deepEqual(result.canonicalEffects.map(e => e.operation), ['lookup', 'fill']);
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

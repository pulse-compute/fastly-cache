// The release inventory is pinned independently of the pack under test.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cache } from './admission.mjs';

const excluded = [cache, '@outside/bounded-cache-fixture'];
const release = [
  'assets', 'cli', 'crypto', 'entities', 'grip', 'jwt', 'mcp', 'provider-fastly', 'provider-node',
  'pulse', 'runtime', 's3', 'wasm-build-support', 'wasm-compiler', 'wasm-contracts', 'wasm-guest-link',
  'wasm-host-runtime', 'wasm-library-kit', 'wasm-runtime-core-as', 'wasm-schema-json'
].map(name => '@pulse-compute/' + name);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'));

export function checkRelease(packages) {
  assert.deepEqual(packages.map(p => p.name).sort(), release, 'Pulse RC.2 package set changed');
}

export function checkDependencies(pkg) {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      const target = spec.trim();
      for (const id of excluded) {
        assert(name !== id && target !== 'npm:' + id && !target.startsWith('npm:' + id + '@'),
          pkg.name + ' references cache in ' + field + ': ' + id);
      }
    }
  }
  for (const field of ['bundledDependencies', 'bundleDependencies']) {
    assert(!Array.isArray(pkg[field]) || !pkg[field].some(id => excluded.includes(id)), pkg.name + ' bundles cache');
  }
}

// Equality alone misses a dependency present in both consumers.
export function checkCacheFreeLock(packages) {
  for (const [path, entry] of Object.entries(packages)) {
    const installed = path.split('node_modules/').at(-1);
    assert(!excluded.includes(installed) && !excluded.includes(entry.name),
      'unexpected cache package at ' + path);
  }
}

function checkLocks(output) {
  const bare = read(output, 'absent-lock.json').packages;
  const installed = read(output, 'package-lock.json').packages;
  checkCacheFreeLock(bare);
  const key = 'node_modules/' + cache;
  assert(!bare[key] && installed[key]);
  assert.equal(installed[key].resolved, installed[''].dependencies[cache]);
  delete installed[key];
  delete installed[''].dependencies[cache];
  assert.deepEqual(installed, bare, 'Installing cache changed the dependency graph');
}

// The installed CLI already validated the compact report. Its JSON replay
// is canonical. Authenticate the full payload before comparing stable data.
export function stableReport({ evidenceHash, ...payload }) {
  assert.deepEqual(evidenceHash, { algorithm: 'sha256', value: sha(JSON.stringify(payload)) });
  const data = structuredClone(payload);
  const { build } = data;
  function omitDuration(row, field) {
    assert(Number.isFinite(row[field]) && row[field] >= 0, field);
    delete row[field];
  }
  omitDuration(build, 'totalDurationMs');
  omitDuration(build, 'compilationDurationMs');
  for (const row of [...build.stages, ...build.compilers]) omitDuration(row, 'durationMs');
  return data;
}

function control(output, id) {
  const dir = join(output, id);
  const bytes = file => readFileSync(join(dir, file));
  const wasm = bytes('main.wasm');
  const manifest = read(dir, 'manifest.json');
  const imports = read(dir, 'imports.json');
  const report = stableReport(read(dir, 'replay.json'));
  const { planHash, ...plan } = read(dir, 'plan.json');
  assert.equal(planHash, sha(JSON.stringify(plan)));
  assert.equal(planHash, manifest.planHash);
  assert.equal(plan.source.sourceHash, sha(bytes('app.ts')));
  assert.equal(manifest.wasm.sha256, sha(wasm));
  assert.equal(manifest.hostExtensions, undefined);
  assert.equal(manifest.bindings.maxDurationMs, 1000);
  assert.equal(manifest.bindings.returningSha256, undefined);
  assert.equal(report.context.primaryArtifactId, 'artifact:' + sha(wasm));
  for (const name of ['hostContributions', 'hostUseSites', 'hostAudits', 'bindings']) {
    assert.deepEqual(report[name], [], id + ' ' + name);
  }
  assert.equal(imports.length, 12);
  assert(!imports.some(i => i.module === 'fastly_cache'));
  assert.deepEqual(imports.map(({ module, name, kind }) => ({ module, name, kind })),
    WebAssembly.Module.imports(new WebAssembly.Module(wasm)));
  return { dir, wasm, plan, planHash, imports, report };
}

// A separate source edit adds unreachable imports. It changes the hashed
// source identity, so prove exactly which bytes differ without weakening the
// raw comparison between the two identical-source builds.
function checkUnused(plain, unused) {
  assert.equal(readFileSync(join(unused.dir, 'app.ts'), 'utf8'),
    `import {lookup, lookupRequired, inspect, inspectRequired, lookupForRefresh, lookupRequiredForRefresh, refresh, fill, fillWithMetadata, cancel} from '${cache}'; ` + readFileSync(join(plain.dir, 'app.ts'), 'utf8'));
  const body = ({ source: { sourceHash, projectSourceHash, ...source }, ...rest }) => ({ source, ...rest });
  assert.deepEqual(body(plain.plan), body(unused.plan));
  assert.deepEqual(plain.imports, unused.imports);
  const before = Buffer.from(plain.planHash, 'utf16le');
  const offset = plain.wasm.indexOf(before);
  assert(offset >= 0 && plain.wasm.lastIndexOf(before) === offset, 'Expected a single embedded plan hash');
  const expected = Buffer.from(plain.wasm);
  Buffer.from(unused.planHash, 'utf16le').copy(expected, offset);
  assert(expected.equals(unused.wasm), 'Unused import changed bytes outside the plan hash');
  return { wasm: sha(unused.wasm), planHash: unused.planHash, offset };
}

export function checkIsolation(output) {
  checkLocks(output);
  const absent = control(output, 'absent');
  const plain = control(output, 'plain');
  const unused = control(output, 'unused');
  const files = {};
  for (const name of ['app.ts', 'config.ts', 'plan.json', 'main.wasm', 'manifest.json', 'imports.json']) {
    const baseline = readFileSync(join(absent.dir, name));
    assert(baseline.equals(readFileSync(join(plain.dir, name))), 'Cache installation changed ' + name);
    files[name] = sha(baseline);
  }
  assert.deepEqual(absent.report, plain.report, 'Cache installation changed report content');
  return {
    packages: release, files, bytes: plain.wasm.length, imports: plain.imports.length,
    planHash: plain.planHash, stableReport: sha(JSON.stringify(plain.report)),
    unusedImport: checkUnused(plain, unused)
  };
}

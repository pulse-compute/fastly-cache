// Run from this checkout with a trusted pack-release output. See test/README.md.
import { fixtureRoot, withWindow } from './qualification/fc-abi-03/window.mjs';
import { cache, cases, checkAdmission, grant, observed, inspections, metadataReaders, refreshReaders, authorityReader } from './admission.mjs';
import { checkIsolation, checkRelease, checkDependencies } from './isolation.mjs';
import { variants } from './transactions/variants.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';

const isolationOnly = process.argv[4] === '--isolation-only';
const requiredRead = process.argv[4] === '--required-read';
const windowFixture = process.argv[4] === '--window-fixture';
const metadata = process.argv[4] === '--metadata';
const renew = process.argv[4] === '--refresh';
const freshness = renew || metadata || windowFixture || process.argv[4] === '--freshness';
const observe = process.argv[4] === '--observations';
assert.equal(process.argv.length, isolationOnly || requiredRead || observe || freshness ? 5 : 4,
  'Usage: node test/installed.mjs PULSE_PACK NEW_RESULTS [--isolation-only | --required-read | --observations | --freshness | --window-fixture | --metadata | --refresh]');
const root = resolve(import.meta.dirname, '..');
const pack = fs.realpathSync(process.argv[2]);
const output = resolve(process.argv[3]);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const env = { ...process.env };
for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'PULSE_SOURCE', 'INIT_CWD']) delete env[key];
function run(cwd, cmd, ...args) {
  return execFileSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 180000,
    maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

if (env.PULSE_VICEROY_BIN) env.PULSE_VICEROY_BIN = fs.realpathSync(env.PULSE_VICEROY_BIN);

// FC-R3 requires the opt-in provider. Keep earlier candidate controls usable.
function requiredOrigin(dir) {
  const script = (file, ...args) => run(dir, process.execPath, '--no-global-search-paths',
    join(import.meta.dirname, 'boundary', file + '.mjs'), ...args);
  const guest = join(temp, 'required-origin');
  const deterministic = JSON.parse(script('build-read', dir, guest));
  const evidence = JSON.parse(script('required-read', guest));
  assert.equal(evidence.wasm, deterministic.wasm);
  const report = join(output, 'required-origin.json');
  write(report, evidence);
  const result = { deterministic, report: hash(report), scenarios: evidence.scenarios, loopback: null };
  if (env.PULSE_VICEROY_BIN) {
    const local = join(temp, 'loopback');
    const binary = JSON.parse(script('build-read', dir, local, 'loopback'));
    const rows = script('loopback-read', local).trim().split('\n').map(line => JSON.parse(line));
    result.loopback = { binary, rows };
  }
  return result;
}

function observations(dir, build) {
  for (const file of ['host.cjs', 'observations.cjs']) {
    fs.copyFileSync(join(import.meta.dirname, 'boundary', file), join(dir, file));
  }
  run(dir, process.execPath, '--no-global-search-paths', 'observations.cjs', output);
  const report = join(output, 'observations.json');
  const { wasm, cases, local } = read(report);
  assert.equal(wasm, build.wasm);
  console.log('Passed', cases.length, 'observation cases. Viceroy', local.status);
  return { report: hash(report), cases: cases.length, local };
}

function boundary(dir, builds) {
  const source = join(import.meta.dirname, 'boundary');
  for (const name of ['handler.ts', 'probe.cjs', 'host.cjs', 'cases.cjs', 'worker.cjs']) {
    fs.copyFileSync(join(source, name), join(dir, name));
  }
  run(dir, process.execPath, '--no-global-search-paths', 'worker.cjs', output);
  const report = join(output, 'boundary.json');
  const { cases, wasm, recovery } = read(report);
  for (const id of ['optional', 'required', 'cancel']) {
    assert.equal(wasm[id], builds.find(b => b.example === id).wasm);
  }
  console.log('Passed', cases.length, 'boundary cases. Viceroy recovery', recovery.status);
  return { report: hash(report), cases: cases.length, recovery: recovery.status };
}

function transactions(dir, builds) {
  if (!env.PULSE_VICEROY_BIN) return { status: 'skipped' };
  const controls = variants(cases).map(test => {
    console.log('Checking', test.id);
    return build(dir, test);
  });
  for (const file of ['transactions.cjs', 'trace.cjs']) {
    fs.copyFileSync(join(import.meta.dirname, 'transactions', file), join(dir, file));
  }
  run(dir, process.execPath, '--no-global-search-paths', 'transactions.cjs', output);
  const report = join(output, 'transactions.json');
  const { scenarios, wasm } = read(report);
  for (const row of [...builds.filter(b => b.pin), ...controls]) {
    assert.equal(wasm[row.example], row.wasm);
  }
  assert.equal(wasm.probe, read(join(output, 'boundary.json')).wasm.probe);
  console.log('Passed', scenarios.length, 'Viceroy transaction scenarios');
  return { status: 'passed', report: hash(report), scenarios: scenarios.length, controls };
}

function stage(dir, withCache) {
  const manifest = read(join(pack, 'pulse-release-manifest.json'));
  const catalog = join(pack, 'pulse-source-release-catalog.json');
  assert.equal(hash(catalog), manifest.sourceCatalog.sha256);
  assert.deepEqual(manifest.packages.map(p => p.name).sort(), read(catalog).packages.map(p => p.name).sort());
  assert.equal(manifest.packageCount, manifest.packages.length);
  checkRelease(manifest.packages);
  const packages = [...manifest.packages];
  if (withCache) {
    const [own] = JSON.parse(run(windowFixture ? fixtureRoot(root, temp) : root, 'npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', output));
    assert.equal(own.name, cache);
    packages.push({ ...own, tarball: own.filename, sha256: hash(join(output, own.filename)) });
  }
  const dependencies = {};
  fs.mkdirSync(join(dir, 'packs'));
  for (const { name, tarball, sha256 } of packages) {
    assert.match(name, /^@pulse-compute\/[a-z0-9-]+$/);
    assert.equal(basename(tarball), tarball);
    assert(!dependencies[name]);
    const file = join(dir, 'packs', tarball);
    fs.copyFileSync(join(name === cache ? output : pack, tarball), file, fs.constants.COPYFILE_EXCL);
    assert.equal(hash(file), sha256, name + ' tarball changed');
    dependencies[name] = 'file:packs/' + tarball;
  }
  assert(dependencies['@pulse-compute/wasm-contracts']);
  // npm may query a registry for nested semver references even with root
  // tarballs present. Bind those edges explicitly, without masking version drift.
  for (const pkg of manifest.packages) {
    assert.equal(pkg.version, manifest.releaseVersion);
    for (const dep of pkg.pulseDependencies) {
      assert(dependencies[dep.name]);
      assert.equal(dep.version, manifest.releaseVersion);
    }
  }
  const overrides = Object.fromEntries(Object.keys(dependencies).map(name => [name, '$' + name]));
  write(join(dir, 'package.json'), { name: 'installed-cache-check', private: true, dependencies, overrides });
  // A missing Pulse dependency must never resolve to the published RC.1.
  fs.writeFileSync(join(dir, '.npmrc'), '@pulse-compute:registry=http://127.0.0.1:1/\n');
  // Replay a reviewed dependency closure without resolving registry metadata.
  // The release manifest, archive and installed-byte checks still apply.
  const locks = env.FASTLY_CACHE_LOCKS;
  if (locks) {
    const pins = read(join(import.meta.dirname, 'qualification/fc-g1/pins.json'));
    const arm = withCache ? 'cache' : 'bare';
    const lock = join(resolve(locks), arm + '.json');
    assert.equal(hash(lock), pins.locks[arm], arm + ' lock changed');
    assert.equal(hash(join(pack, 'pulse-release-manifest.json')), pins.pulse.manifestSha256);
    const { lockfileVersion, packages: entries } = read(lock);
    assert.equal(lockfileVersion, 3);
    assert.deepEqual(entries[''].dependencies, dependencies);
    for (const { name, tarball, integrity } of packages) {
      const e = entries['node_modules/' + name];
      assert.equal(e.resolved, 'file:packs/' + tarball);
      assert.equal(e.integrity, integrity, name + ' lock integrity');
    }
    fs.copyFileSync(lock, join(dir, 'package-lock.json'));
    run(dir, 'npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund');
    assert.equal(hash(join(dir, 'package-lock.json')), pins.locks[arm]);
  } else {
    run(dir, 'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries=1', '--fetch-retry-mintimeout=1000');
  }
  fs.copyFileSync(join(dir, 'package-lock.json'), join(output, withCache ? 'package-lock.json' : 'absent-lock.json'));
  return packages.map(({name, version, tarball, sha256, integrity}) => ({name, version, tarball, sha256, integrity}));
}

function files(base) {
  return fs.readdirSync(base, { recursive: true }).filter(f => {
    const stat = fs.lstatSync(join(base, f));
    assert(!stat.isSymbolicLink(), f);
    return stat.isFile();
  }).sort();
}

const installedName = path => path.replace(/(^|\/)\.gitignore$/, '$1.npmignore');

function verify(dir, packages) {
  const lock = read(join(dir, 'package-lock.json')).packages;
  const roots = packages.map(p => 'node_modules/' + p.name);
  assert.deepEqual(Object.keys(lock).filter(k => k.includes('node_modules/@pulse-compute/')).sort(), roots.sort());
  for (const { name, version, tarball, integrity, sha256 } of packages) {
    const key = 'node_modules/' + name;
    assert.equal(hash(join(dir, 'packs', tarball)), sha256);
    const installed = join(dir, key);
    assert.equal(fs.realpathSync(installed), installed);
    assert.equal(lock[key].resolved, 'file:packs/' + tarball);
    assert.equal(lock[key].integrity, integrity);
    const meta = read(join(installed, 'package.json'));
    assert.equal(meta.name, name);
    assert.equal(meta.version, version);
    if (name !== cache) checkDependencies(meta);
    // Compare actual installed bytes, including generated compiler resources.
    const expected = join(dir, 'expected');
    fs.mkdirSync(expected);
    run(dir, 'tar', '-xzf', join('packs', tarball), '-C', expected, '--strip-components=1');
    const entries = files(expected);
    assert.deepEqual(files(installed), entries.map(installedName).sort());
    for (const file of entries) {
      const target = installedName(file);
      assert.equal(hash(join(installed, target)), hash(join(expected, file)), name + '/' + file);
    }
    fs.rmSync(expected, { recursive: true });
  }
  const withCache = packages.some(p => p.name === cache);
  if (!withCache) {
    assert.throws(() => createRequire(join(dir, 'app.ts')).resolve(cache), { code: 'MODULE_NOT_FOUND' });
  }
  const paths = {};
  for (const [from, specifier] of [
    ...(withCache ? [
      ['app.ts', cache], ['node_modules/' + cache + '/builder.cjs', '@pulse-compute/wasm-contracts/provider/toolchain']
    ] : []),
    ['node_modules/@pulse-compute/cli/bin/pulse.js', '@pulse-compute/wasm-compiler/canonical-project-compiler'],
    ['app.ts', '@pulse-compute/provider-fastly/toolchain']
  ]) {
    const resolved = createRequire(join(dir, from)).resolve(specifier);
    const owner = specifier.split('/').slice(0, 2).join('/');
    assert(fs.realpathSync(resolved).startsWith(join(dir, 'node_modules', owner) + sep));
    paths[specifier] = relative(dir, resolved);
  }
  return paths;
}

function configure(dir, test) {
  const local = { host: test.node ? 'node' : 'fastly', target: 'native', outDir: 'out' };
  if (!test.node) local.fastly = {
    maxDurationMs: test.noDeadline ? undefined : test.budget ?? 1000,
    bindings: { returningSha256: test.pin, backends: test.gate ? { 'https://origin.test': 'origin' } : undefined },
    build: { name: 'cache-installed' }
  };
  const config = { pulse: { entry: 'app.ts', defaultProfile: 'local', strict: true }, local };
  const file = join(dir, '.pulse/config.ts');
  fs.writeFileSync(file, "import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((scope)=> (" +
    JSON.stringify(config) + "));");
  return file;
}

function rejectBuild(dir, pulse, test, result) {
  let diagnostic;
  assert.throws(() => pulse('build'), error => {
    if (error.status !== 3) throw error;
    diagnostic = JSON.parse(error.stderr);
    return diagnostic.error.code === test.error;
  });
  if (test.node) assert.match(diagnostic.error.message, /host\.extension/);
  write(join(result, 'diagnostic.json'), diagnostic);
  const out = join(dir, 'out');
  const artifacts = fs.existsSync(out) ? files(out) : [];
  assert(!artifacts.includes('fastly-native-manifest.json'));
  // Earlier compiler stages may have emitted an intermediate guest.
  for (const name of artifacts.filter(f => f.endsWith('.wasm'))) {
    assert.equal(name, 'canonical-native.wasm');
    const module = new WebAssembly.Module(fs.readFileSync(join(out, name)));
    assert(!WebAssembly.Module.imports(module).some(i => i.module === 'fastly_cache'));
  }
  return { example: test.id, code: diagnostic.error.code, artifacts };
}

function build(dir, test) {
  const result = join(output, test.id);
  fs.mkdirSync(result);
  fs.rmSync(join(dir, 'out'), { recursive: true, force: true });
  const app = join(dir, 'app.ts');
  fs.writeFileSync(app, test.source);
  fs.copyFileSync(app, join(result, 'app.ts'));
  fs.copyFileSync(configure(dir, test), join(result, 'config.ts'));
  const cli = join(dir, 'node_modules/@pulse-compute/cli/bin/pulse.js');
  const pulse = (...args) => run(dir, process.execPath, '--no-global-search-paths', cli, ...args, '--json');
  if (test.error) return rejectBuild(dir, pulse, test, result);
  assert.equal(JSON.parse(pulse('build')).status, 'built');
  const binary = join(result, 'main.wasm');
  const report = join(result, 'report.json');
  const manifest = join(result, 'manifest.json');
  fs.copyFileSync(join(dir, 'out/bin/main.wasm'), binary);
  fs.copyFileSync(join(dir, 'out/pulse-report-inventory.json'), report);
  fs.copyFileSync(join(dir, 'out/fastly-native-manifest.json'), manifest);
  const wasm = hash(binary);
  const native = read(manifest);
  assert.equal(native.primaryArtifact.sha256, wasm);
  if (test.mode !== 'plain') assert.equal(native.hostExtensions.finalWasmSha256, wasm);
  const replay = JSON.parse(pulse('report', '--artifact', report));
  if (test.mode === 'plain') {
    fs.copyFileSync(join(dir, 'out/canonical-native-plan.json'), join(result, 'plan.json'));
    write(join(result, 'replay.json'), replay);
  }
  assert.equal(replay.artifacts.find(a => a.id === replay.context.primaryArtifactId).sha256, wasm);
  const imports = JSON.parse(run(dir, process.execPath, '--experimental-wasm-type-reflection',
    join(import.meta.dirname, 'wasm-imports.mjs'), binary, test.gate ? 'gate' : test.authority ? 'authority' : test.metadata ? 'metadata' : test.mode));
  write(join(result, 'imports.json'), imports);
  checkAdmission(test, native, replay, imports, op => hash(join(dir, 'node_modules', cache, 'runtime', op + '.as.ts')));
  return { example: test.id, source: hash(app), bytes: fs.statSync(binary).size, wasm,
    report: hash(report), manifest: hash(manifest), imports: imports.length, pin: test.pin };
}

fs.mkdirSync(output);
// Pulse records the project basename in its report. Keep it fixed without
// sharing a node_modules directory, lockfile or build output across arms.
const temp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'cache-installed-')));
const dir = join(temp, 'with', 'consumer');
const absent = join(temp, 'without', 'consumer');
const receipt = { node: process.version, isolationOnly, builds: [], rejections: [] };
try {
  assert(!dir.startsWith(root + sep) && !dir.startsWith(pack + sep));
  receipt.packManifest = hash(join(pack, 'pulse-release-manifest.json'));
  receipt.npm = run(temp, 'npm', '--version').trim();
  const plain = cases.find(t => t.id === 'plain');
  const unused = cases.find(t => t.id === 'unused');
  fs.mkdirSync(join(absent, '.pulse'), { recursive: true });
  const baseline = stage(absent, false);
  const paths = verify(absent, baseline);
  const control = build(absent, { ...plain, id: 'absent' });
  assert.deepEqual(verify(absent, baseline), paths);

  fs.mkdirSync(dir, { recursive: true });
  receipt.packages = stage(dir, true);
  assert.deepEqual(receipt.packages.filter(p => p.name !== cache), baseline);
  receipt.paths = verify(dir, receipt.packages);
  fs.mkdirSync(join(dir, '.pulse'));
  const controls = [plain, unused].map(test => build(dir, test));
  const isolation = checkIsolation(output);
  write(join(output, 'isolation.json'), isolation);
  receipt.isolation = { report: hash(join(output, 'isolation.json')), control };
  console.log('Passed cache isolation', control.wasm);
  if (renew) {
    for (const test of [authorityReader, ...refreshReaders]) {
      console.log('Checking', test.id);
      receipt.builds.push(build(dir, test));
    }
    for (const test of [
      { ...refreshReaders[0], id: 'refresh-inspect-grant', pin: metadataReaders[0].pin },
      { ...refreshReaders[1], id: 'refresh-short-grant', pin: refreshReaders[0].pin }
    ]) receipt.rejections.push(build(dir, { ...test, error: 'PULSE_HOST_EXTENSION_BINDING' }));
    for (const file of ['host.cjs', 'refresh.cjs']) {
      fs.copyFileSync(join(import.meta.dirname, 'boundary', file), join(dir, file));
    }
    run(dir, process.execPath, '--no-global-search-paths', 'refresh.cjs', output);
    const report = join(output, 'refresh.json');
    const { wasm, cases: checks, local } = read(report);
    for (const b of receipt.builds) assert.equal(wasm[b.example], b.wasm);
    receipt.refresh = { report: hash(report), cases: checks.length, local };
    console.log('Passed', checks.length, 'refresh cases. Viceroy', local.status);
  } else if (freshness) {
    for (const test of metadata ? metadataReaders : windowFixture ? inspections.map(withWindow) : inspections) {
      console.log('Checking', test.id);
      receipt.builds.push(build(dir, test));
    }
    for (const test of metadata ? [
      { ...metadataReaders[0], id: 'metadata-plain-fill', pin: inspections[0].pin },
      { ...inspections[0], id: 'plain-metadata-fill', pin: metadataReaders[0].pin },
      { ...metadataReaders[1], id: 'metadata-short-wait', pin: metadataReaders[0].pin }
    ] : windowFixture ? [
      { ...withWindow(inspections[0]), id: 'window-stock-grant', pin: inspections[0].pin }
    ] : [
      { ...inspections[0], id: 'inspect-plain-grant', pin: grant },
      { ...inspections[0], id: 'inspect-previous-grant', pin: 'aeeca582b719aa979b52a2c740aac35eb49ca706a900e53ead986418ad9279f6' },
      { ...inspections[1], id: 'inspect-short-grant', pin: inspections[0].pin },
      { ...cases[0], id: 'ordinary-inspect-grant', pin: inspections[0].pin }
    ]) receipt.rejections.push(build(dir, { ...test, error: 'PULSE_HOST_EXTENSION_BINDING' }));
    const suite = metadata ? 'metadata' : 'freshness';
    for (const file of ['host.cjs', 'freshness.cjs', 'metadata.cjs']) {
      fs.copyFileSync(join(import.meta.dirname, 'boundary', file), join(dir, file));
    }
    run(dir, process.execPath, '--no-global-search-paths', 'freshness.cjs', output, windowFixture ? 'window' : suite);
    const report = join(output, suite + '.json');
    const { wasm, cases: checks, local } = read(report);
    for (const b of receipt.builds) assert.equal(wasm[b.example], b.wasm);
    receipt[suite] = { report: hash(report), cases: checks.length, local };
    console.log('Passed', checks.length, suite, 'cases. Viceroy', local.status);
  } else if (observe) {
    receipt.grant = observed.pin;
    const reader = build(dir, observed);
    receipt.builds.push(reader);
    receipt.observations = observations(dir, reader);
  } else if (!isolationOnly) {
    receipt.grant = grant;
    // Direct calls through the installed JavaScript facade must stay unsupported.
    run(dir, process.execPath, '--no-global-search-paths', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { lookup, lookupRequired, inspect, inspectRequired, lookupForRefresh, lookupRequiredForRefresh, refresh, fill, fillWithMetadata, cancel } from '@pulse-compute/fastly-cache';
      for (const fn of [lookup, lookupRequired, inspect, inspectRequired, lookupForRefresh, lookupRequiredForRefresh, refresh, fill, fillWithMetadata, cancel]) assert.throws(() => fn(), /PULSE_HOST_EXTENSION_TARGET/);
    `);
    receipt.javascript = 'PULSE_HOST_EXTENSION_TARGET';
    for (const test of cases.filter(t => t.mode !== 'plain')) {
      console.log('Checking', test.id);
      const row = build(dir, test);
      (test.error ? receipt.rejections : receipt.builds).push(row);
    }
  }
  receipt.builds.push(...controls);
  if (!isolationOnly && !observe && !freshness) {
    fs.copyFileSync(join(output, 'optional/config.ts'), join(output, 'config.ts'));
    receipt.boundary = boundary(dir, receipt.builds);
    if (requiredRead) receipt.requiredOrigin = requiredOrigin(dir);
    receipt.transactions = transactions(dir, receipt.builds);
    assert.notEqual(receipt.builds[0].wasm, receipt.builds[1].wasm, 'Expected distinct handlers');
  }
  assert.deepEqual(verify(dir, receipt.packages), receipt.paths);
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.message;
  if (error.stdout) fs.writeFileSync(join(output, 'failure.stdout'), error.stdout);
  if (error.stderr) fs.writeFileSync(join(output, 'failure.stderr'), error.stderr);
  throw error;
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
  write(join(output, 'receipt.json'), receipt);
}
console.log(JSON.stringify(receipt.builds, null, 2));

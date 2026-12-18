// Run from this checkout with a trusted pack-release output. See test/README.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';

assert.equal(process.argv.length, 4, 'Usage: node test/installed.mjs PULSE_PACK NEW_RESULTS');
const root = resolve(import.meta.dirname, '..');
const pack = fs.realpathSync(process.argv[2]);
const output = resolve(process.argv[3]);
const cache = '@pulse-compute/fastly-cache';
// Reviewed standalone lookup + fill only. Never derive permission from the installed package.
const grant = 'cfb88c781a1d0b92e4f4289d207340de0d2bed1ec433949c460d31bb6125cf3d';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const env = { ...process.env };
for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'PULSE_SOURCE', 'INIT_CWD']) delete env[key];
function run(cwd, cmd, ...args) {
  return execFileSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 180000,
    maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function stage(dir) {
  const manifest = read(join(pack, 'pulse-release-manifest.json'));
  const catalog = join(pack, 'pulse-source-release-catalog.json');
  assert.equal(hash(catalog), manifest.sourceCatalog.sha256);
  assert.deepEqual(manifest.packages.map(p => p.name).sort(), read(catalog).packages.map(p => p.name).sort());
  assert.equal(manifest.packageCount, manifest.packages.length);
  assert(!manifest.packages.some(p => p.name === cache), 'Cache must remain external');
  const [own] = JSON.parse(run(root, 'npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', output));
  assert.equal(own.name, cache);
  const packages = [...manifest.packages, { ...own, tarball: own.filename, sha256: hash(join(output, own.filename)) }];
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
  run(dir, 'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries=1', '--fetch-retry-mintimeout=1000');
  fs.copyFileSync(join(dir, 'package-lock.json'), join(output, 'package-lock.json'));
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
  const paths = {};
  for (const [from, specifier] of [
    ['app.ts', cache], ['node_modules/' + cache + '/builder.cjs', '@pulse-compute/wasm-contracts/provider/toolchain'],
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

function build(dir, example) {
  const result = join(output, example);
  fs.mkdirSync(result);
  fs.rmSync(join(dir, 'out'), { recursive: true, force: true });
  const app = join(dir, 'app.ts');
  fs.copyFileSync(join(root, 'examples', example + '.ts'), app);
  const cli = join(dir, 'node_modules/@pulse-compute/cli/bin/pulse.js');
  const pulse = (...args) => run(dir, process.execPath, '--no-global-search-paths', cli, ...args, '--json');
  const status = JSON.parse(pulse('build'));
  assert.equal(status.status, 'built');
  const binary = join(result, 'main.wasm');
  const report = join(result, 'report.json');
  fs.copyFileSync(join(dir, 'out/bin/main.wasm'), binary);
  fs.copyFileSync(join(dir, 'out/pulse-report-inventory.json'), report);
  fs.copyFileSync(join(dir, 'out/fastly-native-manifest.json'), join(result, 'manifest.json'));
  const bytes = fs.readFileSync(binary);
  assert(WebAssembly.validate(bytes));
  const { finalWasmSha256, importPolicy } = read(join(result, 'manifest.json')).hostExtensions;
  assert.equal(finalWasmSha256, hash(binary));
  assert.deepEqual(importPolicy.contributions.map(c => c.id).sort(), [cache + ':fill', cache + ':lookup']);
  const replay = JSON.parse(pulse('report', '--artifact', report));
  assert.equal(replay.hostContributions.length, 2);
  for (const row of replay.hostContributions) {
    assert.equal(row.package, cache);
    assert.equal(row.service, 'returning.v1');
  }
  assert.equal(replay.hostAudits.length, 1);
  assert.equal(replay.hostAudits[0].returningGrantSha256, grant);
  assert.equal(replay.artifacts.find(a => a.id === replay.context.primaryArtifactId).sha256, finalWasmSha256);
  return { example, source: hash(app), bytes: bytes.length, wasm: finalWasmSha256, report: hash(report),
    manifest: hash(join(result, 'manifest.json')) };
}

fs.mkdirSync(output);
const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'cache-installed-')));
const receipt = { node: process.version, grant, builds: [] };
try {
  assert(!dir.startsWith(root + sep) && !dir.startsWith(pack + sep));
  receipt.packManifest = hash(join(pack, 'pulse-release-manifest.json'));
  receipt.npm = run(dir, 'npm', '--version').trim();
  receipt.packages = stage(dir);
  receipt.paths = verify(dir, receipt.packages);
  const config = {
    pulse: { entry: 'app.ts', defaultProfile: 'local', strict: true },
    local: { host: 'fastly', target: 'native', outDir: 'out', fastly: {
      maxDurationMs: 1000, bindings: { returningSha256: grant }, build: { name: 'cache-installed' }
    } }
  };
  fs.mkdirSync(join(dir, '.pulse'));
  const configFile = join(dir, '.pulse/config.ts');
  fs.writeFileSync(configFile, "import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((scope)=> (" +
    JSON.stringify(config) + "));");
  fs.copyFileSync(configFile, join(output, 'config.ts'));
  for (const example of ['optional', 'required']) receipt.builds.push(build(dir, example));
  assert.deepEqual(verify(dir, receipt.packages), receipt.paths);
  assert.notEqual(receipt.builds[0].wasm, receipt.builds[1].wasm, 'Expected distinct handlers');
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.message;
  if (error.stdout) fs.writeFileSync(join(output, 'failure.stdout'), error.stdout);
  if (error.stderr) fs.writeFileSync(join(output, 'failure.stderr'), error.stderr);
  throw error;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  write(join(output, 'receipt.json'), receipt);
}
console.log(JSON.stringify(receipt.builds, null, 2));

'use strict';
// Read-only. Never import a module or follow a path supplied by the evidence.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { lstatSync, readdirSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const pins = require('./pins.json');
const hash = data => createHash('sha256').update(data).digest('hex');

function checkIndex(root, expected) {
  const index = join(root, 'index.json');
  assert(lstatSync(root).isDirectory() && lstatSync(index).isFile());
  const bytes = readFileSync(index);
  assert.equal(hash(bytes), expected, 'unrecognized evidence index');
  const expectedFiles = JSON.parse(bytes);
  const actual = Object.create(null);
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix + entry.name;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path, key + '/');
      else if (key !== 'index.json') {
        assert(entry.isFile(), key + ' must be a regular file');
        actual[key] = hash(readFileSync(path));
        assert.equal(actual[key], expectedFiles[key], key + ' changed or unexpected');
      }
    }
  }
  visit(root, '');
  for (const key of Object.keys(expectedFiles)) assert(Object.hasOwn(actual, key), key + ' missing');
  return actual;
}

function verify(root) {
  const { pulse, cache, evidence } = pins;
  const files = checkIndex(root, evidence.indexSha256);
  assert.equal(Object.keys(files).length, evidence.files);
  const read = path => JSON.parse(readFileSync(join(root, path)));
  const ci = read('bundle/acceptance.json');
  const installed = read('bundle/installed.json');
  assert.equal(ci.status, 'passed');
  assert.equal(ci.source, pulse.build);
  assert.equal(ci.sourceTree, pulse.sourceTree);
  assert.equal(ci.workingTree, '');
  assert.equal(ci.installedReceiptSha256, files['bundle/installed.json']);
  assert.deepEqual(installed.candidate, { sourceRevision: pulse.build, sourceTree: pulse.sourceTree, workingTree: '' });
  assert(installed.outsideCheckout && installed.packageClosureVerified && installed.status === 'passed');
  assert.deepEqual(ci.packages, installed.packages);
  const pack = read('bundle/packages/pulse-release-manifest.json');
  assert.equal(files['bundle/packages/pulse-release-manifest.json'], pulse.manifestSha256);
  assert.equal(files['bundle/packages/pulse-source-release-catalog.json'], pulse.catalogSha256);
  assert.equal(pack.sourceCatalog.sha256, pulse.catalogSha256);
  assert.equal(pack.schemaVersion, 'pulse.release-packages.v3');
  assert.equal(pack.packages.length, 20);
  assert.deepEqual(Object.fromEntries(pack.packages.map(p => [p.name, p.sha256])), pulse.packages);
  assert.deepEqual(Object.fromEntries(ci.packages.map(p => [p.name, p.sha256])), pulse.packages);
  for (const p of pack.packages) assert.equal(files['bundle/packages/' + p.tarball], p.sha256);
  for (const [name, digest] of Object.entries(pins.locks)) assert.equal(files['locks/' + name + '.json'], digest);
  assert.equal(files['results/package-lock.json'], pins.locks.cache);
  assert.equal(files['results/absent-lock.json'], pins.locks.bare);
  assert.equal(files['results/receipt.json'], evidence.receiptSha256);
  const receipt = read('results/receipt.json');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.packManifest, pulse.manifestSha256);
  assert.equal(receipt.grant, cache.grants.lookupFill);
  assert.equal(receipt.builds.find(b => b.example === 'cancel').pin, cache.grants.lookupCancel);
  assert.equal(receipt.requiredOrigin.deterministic.grant, cache.grants.lookupFillCancel);
  const archive = receipt.packages.find(p => p.name === '@pulse-compute/fastly-cache');
  assert.equal(archive.sha256, cache.archiveSha256);
  assert.equal(files['extensions/' + archive.tarball], cache.archiveSha256);
  assert(Object.entries(files).some(([key, value]) => key.startsWith('extensions/') && value === pins.healthControl.tarball));
  assert.equal(files['controls.json'], evidence.controlsSha256);
  assert.equal(files['abi.json'], evidence.abiSha256);
  const controls = read('controls.json');
  const builds = controls.filter(c => c.code === 'built');
  assert.equal(new Set(controls.map(c => c.id)).size, 86);
  assert.equal(builds.length, 62);
  const abi = read('abi.json');
  assert.deepEqual(abi.map(c => c.id), builds.map(c => c.id));
  for (const { id, operations, grant, imports } of abi) {
    const restricted = imports.filter(i => ['fastly_cache', 'fastly_backend'].includes(i.module));
    const active = id.endsWith('-active') || id.endsWith('-own');
    const isCache = id.includes('-cache-');
    assert.deepEqual(operations, active ? (isCache ? ['lookup', 'fill'] : ['observe']) : [], id);
    assert.equal(grant, active ? (isCache ? cache.grants.lookupFill : pins.healthControl.grant) : null, id);
    assert.equal(restricted.length, active ? (isCache ? 9 : 1) : 0, id);
    assert(restricted.every(i => i.module === (isCache ? 'fastly_cache' : 'fastly_backend')), id);
  }
  for (const c of controls) {
    const dir = 'matrix/' + c.id + '/';
    for (const [name, sha] of Object.entries(c.files)) assert.equal(files[dir + name], sha);
    const result = read(dir + (c.code === 'built' ? 'stdout' : 'stderr'));
    assert.equal(result.error?.code ?? result.status, c.code);
    assert.equal(files[dir + 'out/bin/main.wasm'], c.wasm);
    assert.equal(c.wasm, c.baseline);
  }
  const frozen = readFileSync(join(__dirname, '../fcq-00/freeze.json'));
  assert.equal(hash(frozen), evidence.freezeSha256);
  const { candidate } = JSON.parse(frozen);
  assert.equal(cache.archiveSha256, candidate.tarball);
  assert.equal(cache.grants.lookupFillCancel, candidate.grant);
  assert.equal(files['guests/identity.json'], evidence.identitySha256);
  const guests = read('guests/identity.json');
  assert.equal(guests.pulse, pulse.merged);
  assert.equal(guests.cache, cache.merged);
  assert.equal(files['guests/app.ts'], candidate.handler);
  assert.deepEqual(guests.versions, candidate.versions);
  for (const [ms, v] of Object.entries(candidate.versions)) {
    assert.equal(files[`guests/application-${ms}.wasm`], v.application);
    assert.equal(files[`guests/probe-${ms}.ts.wasm`], v.probe);
    assert.equal(files[`guests/probe-${ms}.ts`], v.probeSource);
    assert.equal(files[`guests/config-${ms}.ts`], v.config);
  }
  return { packages: pack.packages.length, builds: builds.length, rejected: controls.length - builds.length,
    historicalBinaries: 2 * Object.keys(guests.versions).length, hosted: 'unqualified', publication: 'hold' };
}

if (require.main === module) {
  assert.equal(process.argv.length, 3, 'Usage: node verify.cjs EXTRACTED_REPLAY');
  console.log(JSON.stringify(verify(resolve(process.argv[2])), null, 2));
}
module.exports = { checkIndex, verify };

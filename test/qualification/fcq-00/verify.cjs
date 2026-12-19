'use strict';

// Check an extracted evidence directory without running code from it.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { lstatSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { review } = require('../review.cjs');

const freezeSha256 = '7c32d13b125131feb6bf9edb30d6f93ceb2ac50b7bf16e80fec0d840829d719f';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function pinned(file, digest) {
  const bytes = readFileSync(file);
  assert.equal(sha(bytes), digest, file);
  return bytes;
}

function policy() {
  const freeze = JSON.parse(pinned(join(__dirname, 'freeze.json'), freezeSha256));
  const retest = JSON.parse(pinned(join(__dirname, '../retest.json'), freeze.retestSha256));
  pinned(join(__dirname, '../README.md'), freeze.oracleSha256);
  // The integrated build reproduced the provisional outputs, despite new inputs.
  for (const key of ['versions', 'grant', 'tarball', 'handler']) {
    assert.deepEqual(freeze.candidate[key], retest.standalone[key], key);
  }
  assert.notEqual(freeze.candidate.pack, retest.standalone.pack);
  assert.deepEqual(freeze.candidate.wait, retest.protocol.wait);
  return { freeze, retest };
}

// Never follow links, accept extra binaries or resolve a name from an unverified receipt.
function inventory(root) {
  const files = new Set();
  function walk(dir) {
    const path = join(root, dir);
    const stat = lstatSync(path);
    if (stat.isFile()) files.add(dir);
    else {
      assert(stat.isDirectory(), 'Expected a regular file or directory: ' + path);
      for (const name of readdirSync(path)) walk(dir ? dir + '/' + name : name);
    }
  }
  walk('');
  return {
    read(name, digest) {
      assert(files.delete(name), 'Missing or repeated artifact: ' + name);
      return pinned(join(root, name), digest);
    },
    finish() {
      assert.deepEqual([...files], [], 'Unexpected artifacts: ' + [...files].join(', '));
    }
  };
}

function checkPacks(read, freeze) {
  const { candidate } = freeze;
  const pack = JSON.parse(read('pack/pulse-release-manifest.json', candidate.pack));
  read('pack/pulse-source-release-catalog.json', freeze.catalog);
  const receipt = JSON.parse(read('installed/receipt.json', freeze.receipt));
  const lock = JSON.parse(read('installed/package-lock.json', freeze.lock));
  assert.equal(receipt.packManifest, candidate.pack);
  assert.equal(receipt.status, 'passed');
  assert.equal(pack.packages.length, 20);
  assert.equal(new Set(receipt.packages.map(p => p.name)).size, 21);
  for (const p of receipt.packages) {
    const cache = p.name === '@pulse-compute/fastly-cache';
    if (cache) assert.equal(p.sha256, candidate.tarball);
    else assert.equal(pack.packages.find(row => row.name === p.name)?.sha256, p.sha256);
    const entry = lock.packages['node_modules/' + p.name];
    assert.equal(entry.resolved, 'file:packs/' + p.tarball);
    assert.equal(entry.version, p.version);
    assert.equal(entry.integrity, p.integrity);
    read((cache ? 'installed/' : 'pack/') + p.tarball, p.sha256);
  }
  return receipt.packages.length;
}

function checkArms(read, { candidate, manifests }, { historical, protocol }) {
  read('archive/candidate/' + historical.fixture.file, historical.fixture.sha256);
  read('standalone/app.ts', candidate.handler);
  const identity = JSON.stringify(candidate, null, 2) + '\n';
  read('standalone/identity.json', sha(identity));
  for (const ms of protocol.budgetsMs) {
    const control = historical.versions[ms];
    const build = candidate.versions[ms];
    read('archive/candidate/bounded-' + ms + '.wasm', control.application);
    read('standalone/application-' + ms + '.wasm', build.application);
    for (const [arm, pins] of [['historical', control], ['standalone', build]]) {
      const source = arm + '/probe-' + ms + '.ts';
      read(source, pins.probeSource);
      read(source + '.wasm', pins.probe);
    }
    read('standalone/config-' + ms + '.ts', build.config);
    const manifest = JSON.parse(read('standalone/manifest-' + ms + '.json', manifests[ms]));
    assert.equal(manifest.bindings.maxDurationMs, ms);
    assert.equal(manifest.bindings.timeoutDiagnostics, false);
    const { contributions, finalWasmSha256 } = manifest.hostExtensions;
    assert.equal(finalWasmSha256, build.application);
    assert.deepEqual(contributions.map(c => c.operation).sort(), ['cancel', 'fill', 'lookup']);
    assert(contributions.every(c => c.contractId === 'pulse.fastly-cache'));
    assert.deepEqual(contributions.find(c => c.operation === 'lookup').definition.wait, candidate.wait);
  }
}

function checkPlan(plan, { acceptance }, { protocol }) {
  const { perCell, perArm, roles, modes } = acceptance;
  assert.equal(plan.length, protocol.trialsPerArm);
  assert.equal(new Set(plan.map(t => t.id)).size, plan.length);
  const cells = protocol.sites.length * protocol.budgetsMs.length;
  assert.equal(perCell.passed * cells, perArm.passed);
  assert.equal(perArm.passed, plan.length);
  assert.equal(perCell.responses * cells, perArm.responses);
  assert.equal(perArm.responses, protocol.responsesPerArm);
  for (const site of protocol.sites) for (const budget of protocol.budgetsMs) {
    const cell = plan.filter(t => t.site === site && t.budget === budget);
    assert.equal(cell.length, perCell.passed);
    assert.equal(cell.filter(t => t.variant && t.kind === 'bounded').length, perCell.policy);
    for (const kind of roles) for (const mode of modes) {
      const trials = cell.filter(t => !t.variant && t.kind === kind && t.mode === mode);
      assert.equal(trials.length, perCell.repeatsPerModeAndRole, [site, budget, kind, mode].join('/'));
    }
  }
}

function verify(root) {
  const { freeze, retest } = policy();
  const { read, finish } = inventory(root);
  const packages = checkPacks(read, freeze);
  checkArms(read, freeze, retest);
  for (const [name, digest] of Object.entries(retest.archive)) {
    const bytes = read('archive/' + name, digest);
    if (name === 'plan.json') checkPlan(JSON.parse(bytes), freeze, retest);
  }
  finish();
  const { report } = review(join(root, 'archive'));
  assert.equal(report.status, 'blocked');
  return { freezeSha256, packages, candidate: freeze.candidate, historical: retest.historical,
    planSha256: retest.archive['plan.json'], protocol: retest.protocol, acceptance: freeze.acceptance,
    historicalMisses: report.failures.map(f => f.id), artifacts: 'verified',
    hosted: 'unqualified', publication: 'hold' };
}

if (require.main === module) {
  try {
    assert.equal(process.argv.length, 3, 'Usage: node verify.cjs ARTIFACTS');
    console.log(JSON.stringify(verify(process.argv[2]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = { policy, inventory, checkPlan, verify };

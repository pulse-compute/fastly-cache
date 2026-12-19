'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { inventory, policy, checkPlan } = require('./verify.cjs');

test('reviewed policy separates the historical and integrated builds', () => {
  const { freeze, retest } = policy();
  assert.notEqual(freeze.candidate.grant, retest.historical.grant);
  assert.notEqual(freeze.candidate.pack, retest.historical.pack);
  const binaries = [freeze.candidate, retest.historical].flatMap(arm =>
    Object.values(arm.versions).flatMap(v => [v.application, v.probe]));
  assert.equal(new Set(binaries).size, 8);
  assert.deepEqual(retest.protocol.wait, { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 });
  assert.deepEqual(freeze.acceptance.arms, ['historical', 'standalone']);
  assert.equal(freeze.acceptance.diagnosticsScored, false);
  assert.equal(freeze.acceptance.measuredRetries, 0);
  assert.equal(freeze.acceptance.pooling, false);
});

test('the same total cannot hide a missing role, mode, POP, budget or repeated trial', () => {
  const { freeze, retest } = policy();
  const plan = [];
  for (const site of ['iad', 'lhr']) for (const budget of [2000, 1000]) {
    for (const kind of ['bounded', 'probe']) {
      for (const mode of ['prompt', 'slow', '4028', 'cancel', 'interrupt']) {
        for (let i = 0; i < 2; i++) plan.push({ id: plan.length, site, budget, kind, mode });
      }
    }
    for (let i = 0; i < 25; i++) {
      plan.push({ id: plan.length, site, budget, kind: 'bounded', variant: 'policy' });
    }
  }
  checkPlan(plan, freeze, retest);
  for (const change of [{ kind: 'probe' }, { mode: 'slow' }, { site: 'lhr' },
    { budget: 1000 }, { id: 1 }, { variant: 'policy' }]) {
    const changed = [{ ...plan[0], ...change }, ...plan.slice(1)];
    assert.throws(() => checkPlan(changed, freeze, retest));
  }
});

test('reject missing, changed, surplus and linked files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fcq-00-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const name = 'candidate.wasm';
  const digest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  assert.throws(() => inventory(dir).read(name, digest), /Missing/);
  writeFileSync(join(dir, name), 'different bytes');
  assert.throws(() => inventory(dir).read(name, digest), /candidate.wasm/);
  writeFileSync(join(dir, name), '');
  const files = inventory(dir);
  assert.throws(() => files.finish(), /Unexpected/);
  files.read(name, digest);
  files.finish();
  assert.throws(() => files.read(name, digest), /repeated/);
  symlinkSync(dir, join(dir, 'alias'));
  assert.throws(() => inventory(dir), /regular file/);
});

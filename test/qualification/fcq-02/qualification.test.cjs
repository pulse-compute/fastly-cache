'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { plan, roles, key } = require('./plan.mjs');
const { checkTrial, checkReadiness } = require('./audit.cjs');
const { hosted, checkResources, cleanup } = require('./run.cjs');
const { read, write } = require('./prepare.cjs');

test('both budgets use distinct application and diagnostic slots and isolated eight-segment keys', () => {
  assert.equal(plan.length, 26);
  assert.equal(new Set(plan.map(key)).size, 26);
  for (const t of plan) {
    assert.equal(key(t).split(':').length, 8);
    assert(key(t).includes(':p' + t.id + ':'));
    assert(key(t).startsWith('fcq01:fcq02:'));
    assert(key(t).length <= 118);
  }
  for (const budget of [1000, 2000]) for (const diagnostic of [true, false]) {
    const rows = plan.filter(t => t.budget === budget && t.diagnostic === diagnostic);
    assert.equal(new Set(rows.map(t => t.role)).size, 1);
    assert.equal(rows.length, diagnostic ? 7 : 6);
  }
});

test('readiness needs consecutive complete denials and preserves any unauthorized success', () => {
  const rows = [{ path: 'ping', row: { edge: 'DEN', origin: 'DEN', data: 'fcq02' } }];
  for (const k of ['origin', ...Object.keys(roles)]) {
    for (let i = 0; i < 2; i++) rows.push({ path: 'deny-' + k, row: { edge: 'DEN',
      requests: Array.from({ length: 12 }, () => ({ pop: 'DEN', status: 403, denied: true })) } });
  }
  checkReadiness(rows, true);
  assert.throws(() => checkReadiness(rows.slice(0, -1), true));
  rows.splice(1, 0, { path: 'deny-origin', row: { edge: 'DEN', requests: [{ status: 200 }] } });
  assert.throws(() => checkReadiness(rows, true), /unauthorized/);
});

test('a fresh fill after cancellation needs a second read and a warm recheck', () => {
  const t = plan.find(t => t.mode === 'cancel');
  const signals = ['start','prime'].map(op => ({ op, status: 200, pop: 'DEN' }));
  const row = { id: t.id, edge: 'DEN', signals, requests: [
    { who: '00', status: 403, label: null, body: 'denied' },
    { who: '12', status: 200, label: 'filled', body: 'exact' },
    { who: '13', status: 200, label: 'hit', body: 'exact' }
  ].map(r => ({ ...r, raw: null, pop: 'DEN', ms: 1 })) };
  const events = ['current!00','current!12','current!13','verify!00','verify!12','verify!13',
    'value!xx','value!xx'].map(s => 'r!' + t.id + '!' + s + '!DEN');
  const check = (e = events) => checkTrial(t, row, e, true);
  check();
  assert.throws(() => check(events.slice(0, -1)), /receipts/);
  assert.throws(() => check([...events, events[0]]), /receipts/);
  assert.throws(() => check(events.filter(e => !e.includes('verify!13'))), /receipts/);
  row.requests[1].pop = 'LHR';
  assert.throws(() => check(), /POP/);
  row.requests[1].pop = 'DEN';
  row.requests[1].label = 'hit';
  assert.throws(() => check(), /response/);
});

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'fcq02-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefix = 'pulse-04b-' + 'a'.repeat(20);
  const config = { launch: true, digest: 'f'.repeat(64), files: {}, access: 'private-access', control: 'private-control' };
  const state = { prefix, receipt: config.digest, kv: 'fresh', services: {} };
  for (const role of ['driver', 'origin', ...Object.keys(roles)]) {
    const name = prefix + '-' + role;
    const sha256 = String(Object.keys(config.files).length).repeat(64);
    config.files[role] = { sha256 };
    state.services[role] = { name, id: 'new' + role, version: 1, activated: true, activationAttempted: true,
      before: true, after: true, domain: name + '.edgecompute.app', wasmSha256: sha256,
      packageSha512: 'c'.repeat(128), filesHash: 'd'.repeat(128) };
  }
  const commands = [];
  const save = () => write(join(dir, 'resources.json'), state);
  function command(op) {
    commands.push(op);
    if (op === 'deploy') {
      const configFile = read(join(dir, 'private.json'));
      assert.deepEqual(Object.keys(configFile).sort(), ['digest', 'files', 'launch']);
    }
    if (op === 'retire') {
      for (const row of Object.values(state.services)) Object.assign(row, { deactivated: true, deleted: true, absent: 404 });
      Object.assign(state, { empty: true, kvDeleted: true, kvAbsent: 404 });
    }
    save();
  }
  return { dir, config, state, command, commands };
}

test('a partial deployment always retires its journal before returning the original error', async t => {
  const { dir, config, state, command, commands } = fixture(t);
  state.services = { origin: state.services.origin };
  await assert.rejects(hosted(dir, config, op => {
    command(op);
    if (op === 'deploy') throw Error('partial');
  }, assert.fail), /partial/);
  assert.deepEqual(commands, ['deploy', 'retire']);
  assert.equal(read(join(dir, 'cleanup.json')).retired.length, 1);
  assert(!fs.existsSync(join(dir, 'private.json')));
});

test('measurement failure still inspects versions and requires teardown proof', async t => {
  const { dir, config, state, command, commands } = fixture(t);
  await assert.rejects(hosted(dir, config, command, async () => { throw Error('measurement'); }), /measurement/);
  assert.deepEqual(commands, ['deploy', 'before', 'after', 'retire']);
  assert.equal(cleanup(state).retired.length, 6);
  assert.throws(() => cleanup({ ...state, kvAbsent: 200 }), /KV/);
  state.services.live.absent = false;
  assert.throws(() => cleanup(state), /teardown/);
});

test('a changed package, domain or active version blocks acceptance', async t => {
  const { dir, config, state, command, commands } = fixture(t);
  await assert.rejects(hosted(dir, config, command, async () => {
    state.services.driver.filesHash = 'b'.repeat(128);
  }), assert.AssertionError);
  assert.equal(commands.at(-1), 'retire');
  for (const patch of [{ domain: 'unrelated.test' }, { version: 2 }, { wasmSha256: 'bad' }]) {
    const changed = structuredClone(state);
    Object.assign(changed.services.live, patch);
    assert.throws(() => checkResources(changed, config, 'before'));
  }
});

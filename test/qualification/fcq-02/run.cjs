'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join, dirname, resolve, sep } = require('node:path');
const { prepare, guests, controllerHash, read, write, sha, hash } = require('./prepare.cjs');
const { roles } = require('./plan.mjs');
const { local, measure } = require('./runner.cjs');
const { audit } = require('./audit.cjs');

function checkResources(state, config, phase) {
  assert.match(state.prefix, /^pulse-04b-[a-f0-9]{20}$/);
  assert.equal(state.receipt, config.digest);
  assert.match(state.kv, /^[a-zA-Z0-9]+$/);
  const names = Object.keys(config.files);
  assert.deepEqual(Object.keys(state.services).sort(), names.sort());
  assert.equal(new Set(Object.values(state.services).map(r => r.id)).size, names.length);
  return Object.fromEntries(names.map(name => {
    const row = state.services[name];
    assert.equal(row.name, state.prefix + '-' + name);
    assert.equal(row.domain, row.name + '.edgecompute.app');
    assert.equal(row.version, 1);
    assert(row.activated && row[phase]);
    assert.equal(row.wasmSha256, config.files[name].sha256);
    assert.match(row.packageSha512, /^[0-9a-f]{128}$/);
    assert.match(row.filesHash, /^[0-9a-f]{128}$/);
    const { version, wasmSha256, packageSha512, filesHash } = row;
    return [name, { service: hash(row.id), version, wasmSha256, packageSha512, filesHash }];
  }));
}

function cleanup(state) {
  const rows = Object.values(state.services);
  assert(rows.every(row => row.deleted && row.absent && (!row.activationAttempted || row.deactivated)),
    'service teardown incomplete');
  if (state.kv) assert(state.empty && state.kvDeleted && state.kvAbsent === 404, 'KV teardown incomplete');
  return { retired: rows.map(row => hash(row.id)).sort(), empty: state.empty, kvAbsent: state.kvAbsent };
}

// Only the digest-pinned controller gets the QA credential. Always retire
// from its fresh creation journal, including after partial provisioning.
async function hosted(dir, config, control, run) {
  const journal = join(dir, 'resources.json');
  const manifest = join(dir, 'private.json');
  const { files, digest, launch } = config;
  write(manifest, { files, digest, launch });
  try {
    control('deploy');
    control('before');
    const state = read(journal);
    const before = checkResources(state, config, 'before');
    write(join(dir, 'before.json'), before);
    try {
      return await run('https://' + state.services.driver.domain);
    } finally {
      control('after');
      const after = checkResources(read(journal), config, 'after');
      write(join(dir, 'after.json'), after);
      assert.deepEqual(after, before);
    }
  } finally {
    if (fs.existsSync(journal)) {
      control('retire');
      write(join(dir, 'cleanup.json'), cleanup(read(journal)));
    }
    fs.rmSync(manifest, { force: true });
  }
}

function review(bundle, dir, live) {
  const { frozen, files } = guests(bundle);
  const identity = read(join(dir, 'identity.json'));
  assert.equal(identity.scored, false);
  assert.equal(identity.freeze, frozen.freezeSha256);
  assert.equal(identity.grant, frozen.candidate.grant);
  assert.equal(identity.cache, frozen.candidate.tarball);
  assert.equal(identity.pulse, frozen.candidate.pulse);
  assert.deepEqual(identity.roles, roles);
  assert.deepEqual(identity.plan, require('./plan.mjs').plan);
  for (const name of ['driver.js', 'origin.js', 'plan.mjs']) {
    assert.equal(identity.source[name], sha(join(__dirname, name)));
  }
  for (const [name, file] of Object.entries(files)) assert.equal(identity.wasm[name], file.sha256);
  for (const name of ['origin', 'driver']) assert.equal(identity.wasm[name], sha(join(dir, name + '.wasm')));
  const digest = sha(join(dir, 'identity.json'));
  const summary = audit(read(join(dir, 'observations.json')), digest, live);
  if (live) {
    const before = read(join(dir, 'before.json'));
    const retired = read(join(dir, 'cleanup.json'));
    assert.deepEqual(read(join(dir, 'after.json')), before);
    assert.deepEqual(Object.keys(before).sort(), [...Object.keys(roles), 'origin', 'driver'].sort());
    for (const [name, row] of Object.entries(before)) {
      assert.equal(row.version, 1);
      assert.equal(row.wasmSha256, identity.wasm[name]);
    }
    assert.deepEqual(retired.retired, Object.values(before).map(r => r.service).sort());
    assert(retired.empty && retired.kvAbsent === 404);
  }
  return summary;
}

async function main() {
  const [mode, input, output] = process.argv.slice(2);
  assert(process.argv.length === 5 && ['local','hosted','review-local','review-hosted'].includes(mode),
    'Usage: node run.cjs local|hosted|review-local|review-hosted FCQ01_DIRECTORY OUTPUT');
  if (mode.startsWith('review-')) {
    console.log(review(resolve(input), resolve(output), mode === 'review-hosted'));
    return;
  }
  const live = mode === 'hosted';
  const token = process.env.FASTLY_API_TOKEN;
  delete process.env.FASTLY_API_TOKEN;
  if (live) assert(token, 'Bind FASTLY_API_TOKEN in an authorized QA runner');
  const pulse = resolve(process.env.PULSE_SOURCE);
  const sdk = process.env.FASTLY_JS_COMPUTE || join(pulse, 'packages/provider-fastly/node_modules/@fastly/js-compute');
  const controller = join(pulse, 'wasm/test/qualification/cache/hosted/control.py');
  assert.equal(sha(controller), controllerHash);
  const bundle = fs.realpathSync(input);
  const dir = resolve(output);
  const parent = fs.realpathSync(dirname(dir));
  assert(parent !== bundle && !parent.startsWith(bundle + sep), 'Use a separate results directory');
  process.umask(0o077);
  fs.mkdirSync(dir);
  const config = prepare(bundle, dir, resolve(sdk));
  const abort = new AbortController();
  const stop = () => abort.abort();
  const run = url => measure(url, config, dir, live, abort.signal);
  const control = op => {
    assert.equal(sha(controller), controllerHash);
    execFileSync('python3', ['-I', controller, op, dir], {
      env: { ...process.env, FASTLY_API_TOKEN: token }, stdio: ['ignore', 'ignore', 'inherit']
    });
  };
  if (live) {
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try { await hosted(dir, config, control, run); }
    finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } else await local(pulse, process.env.PULSE_VICEROY_BIN, dir, config, run);
  const summary = review(bundle, dir, live);
  if (!live) summary.viceroy = sha(process.env.PULSE_VICEROY_BIN);
  write(join(dir, 'summary.json'), summary);
  console.log(summary);
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { hosted, checkResources, cleanup };

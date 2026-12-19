'use strict';

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { join } = require('node:path');
const { verify } = require('../fcq-00/verify.cjs');
const pins = require('../fcq-01/pins.json');
const { roles, plan } = require('./plan.mjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = path => hash(fs.readFileSync(path));
const read = path => JSON.parse(fs.readFileSync(path));
const write = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const controllerHash = '29fcaeee59cc53d92bc02b63a7f76f2795e44666a05e95bd7c7006fe8d55e1eb';

function guests(bundle) {
  const artifacts = join(bundle, 'artifacts');
  const frozen = verify(artifacts);
  assert.equal(pins.freeze, frozen.freezeSha256);
  assert.deepEqual(read(join(bundle, 'results/identity.json')), pins);
  const files = {};
  for (const [role, { budget, diagnostic }] of Object.entries(roles)) {
    const file = diagnostic ? join(bundle, 'results/standalone-' + budget + '.wasm')
      : join(artifacts, 'standalone/application-' + budget + '.wasm');
    const expected = diagnostic ? pins.builds.find(b => b.id === 'standalone-' + budget).wasm
      : frozen.candidate.versions[budget].application;
    assert.equal(sha(file), expected);
    files[role] = { file, sha256: expected };
  }
  return { frozen, files };
}

function prepare(bundle, out, sdk) {
  const { frozen, files } = guests(bundle);
  assert.equal(read(join(sdk, 'package.json')).version, '3.43.1');
  const compiler = join(sdk, 'dist/cli/js-compute-runtime-cli.js');
  const control = randomBytes(32).toString('hex');
  const access = randomBytes(32).toString('hex');
  // Bind the driver's drop witness to the FCQ-01 wire format.
  assert.equal(pins.fields.length, 32);
  assert.deepEqual([4, 8, 16, 17, 19].map(i => pins.fields[i]),
    ['readiness', 'granted', 'transfer', 'releaseStatus', 'cleanupFailed']);
  const source = {};
  for (const name of ['plan.mjs', 'origin.js', 'driver.js']) {
    const path = join(__dirname, name);
    source[name] = sha(path);
    const text = fs.readFileSync(path, 'utf8').replace('CONTROL_SHA256', hash(control)).replace('ACCESS_SHA256', hash(access));
    fs.writeFileSync(join(out, name), text);
  }
  for (const role of ['origin', 'driver']) {
    const file = join(out, role + '.wasm');
    execFileSync(process.execPath, [compiler, '--exclude-sources', role + '.js', file], {
      cwd: out, timeout: 120000, env: { PATH: process.env.PATH, HOME: process.env.HOME }
    });
    files[role] = { file, sha256: sha(file) };
  }
  const identity = { schema: 'fcq-02', scored: false, freeze: pins.freeze, pulse: frozen.candidate.pulse,
    cache: frozen.candidate.tarball, grant: frozen.candidate.grant, sdk: '3.43.1', source,
    wasm: Object.fromEntries(Object.entries(files).map(([k,v]) => [k, v.sha256])), roles, plan };
  write(join(out, 'identity.json'), identity);
  return { launch: true, digest: sha(join(out, 'identity.json')), access, control, files };
}
module.exports = { prepare, guests, controllerHash, read, write, sha, hash };

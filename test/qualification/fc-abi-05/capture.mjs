import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grants from '../../refresh-grants.json' with { type: 'json' };
import prior from '../fc-abi-04/evidence.json' with { type: 'json' };
import { importsByModule } from '../fc-abi-00/inventory.mjs';
import { checkReader, checkTrials } from './check.mjs';

const [, , ordinary, installed, probe, hosted] = process.argv;
assert(hosted, 'Expected ORDINARY INSTALLED PROBE HOSTED');
const read = (dir, name) => readFileSync(join(dir, name));
const json = (dir, name) => JSON.parse(read(dir, name));
execFileSync(process.execPath, [fileURLToPath(new URL('../fc-abi-01/ordinary.mjs', import.meta.url)), ordinary]);
const receipt = json(installed, 'receipt.json');
assert.equal(receipt.status, 'passed');
const control = json(ordinary, 'receipt.json');
assert.equal(receipt.packManifest, control.packManifest);
assert.deepEqual(receipt.packages, control.packages);
const cache = receipt.packages.find(p => p.name === '@pulse-compute/fastly-cache');
assert.equal(hash('sha256', read(installed, cache.tarball)), cache.sha256);
const raw = read(installed, 'refresh.json');
assert.equal(hash('sha256', raw), receipt.refresh.report);
const { wasm, cases, local } = JSON.parse(raw);
const { verified, reader, trials, propagation, deleted, absent, wasm: deployed } = json(hosted, 'service.json');
const build = json(probe, 'build.json');
const replay = json(probe, 'local.json');
assert.equal(hash('sha256', read(probe, 'overlap.wasm')), build.sha256);
assert.equal(replay.wasm, build.sha256);
assert.deepEqual(verified, [1, 2]);
assert(deleted && absent);
assert.deepEqual(deployed, [wasm.lookupRequiredForRefresh, build.sha256]);
assert.equal(local.sha256, prior.metadata.local.sha256);
const rejected = receipt.rejections.map(row => row.example);
assert.deepEqual(rejected, ['refresh-inspect-grant', 'refresh-short-grant']);
assert(receipt.rejections.every(r => r.code === 'PULSE_HOST_EXTENSION_BINDING'));
const builds = {};
const core = [...prior.core, 'transaction_update'].sort();
for (const name of ['lookupForRefresh', 'lookupRequiredForRefresh', 'authority']) {
  const row = receipt.builds.find(b => b.example === name);
  const bytes = read(installed, name + '/main.wasm');
  assert.equal(hash('sha256', bytes), row.wasm);
  assert.equal(wasm[name], row.wasm);
  const profile = name === 'authority' ? 'lookupRequiredForRefresh' : name;
  assert.equal(row.pin, grants[profile]['lookup+fillWithMetadata+cancel+refresh']);
  assert.deepEqual(importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(bytes))).fastly_cache, core);
  const checks = cases.filter(c => c.guest === name);
  assert.equal(checks.length, name === 'authority' ? 6 : 24);
  for (const { events } of checks) {
    assert(events.filter(e => e === 'start').length <= 1);
    assert(events.filter(e => ['insert', 'update', 'cancel'].includes(e)).length <= 1);
    if (events.includes('update')) assert.deepEqual(events.slice(-2), ['update', 'close']);
  }
  if (name === 'lookupRequiredForRefresh') {
    const manifest = json(installed, name + '/manifest.json');
    const keys = { lookup: name, fill: 'fillWithMetadata', refresh: 'refresh', cancel: 'cancel' };
    for (const c of manifest.hostExtensions.contributions) {
      assert.equal(c.definition.runtimeSha256, build.contracts[keys[c.definition.operation]]);
    }
  }
  builds[name] = { bytes: bytes.length, sha256: row.wasm, grant: row.pin, cases: checks.length };
}
checkReader(reader);
const summary = checkTrials(trials);
const overlap = checkTrials([replay.rows], false);
const evidence = {
  pulse: prior.pulse, cacheTarball: cache.sha256, builds, rejected, core,
  coverage: { ...prior.coverage, implemented: new Set(core).size },
  local: { ...local, overlap }, diagnostic: build,
  hosted: { deployed, propagation, reader, summary, retired: true, trials }
};
// Keep one named participant per line in the portable transcript.
console.log(JSON.stringify(evidence, null, 2).replace(/\{\n\s+"state": [^{}]+?\}/g, s => JSON.stringify(JSON.parse(s))));

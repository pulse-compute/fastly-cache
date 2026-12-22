// Emit a portable delta against the original FC-ABI-00 control. Only accept
// full installed results, including both Viceroy replays, for coverage credit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grants from '../../lookup-grants.json' with { type: 'json' };
import baseline from '../fc-abi-00/baseline.json' with { type: 'json' };
import { importsByModule } from '../fc-abi-00/inventory.mjs';

const [, , ordinary, inspected] = process.argv;
assert(inspected, 'Usage: node capture.mjs ORDINARY_RESULTS FRESHNESS_RESULTS');
const control = fileURLToPath(new URL('../fc-abi-01/ordinary.mjs', import.meta.url));
execFileSync(process.execPath, [control, ordinary]);
const read = (dir, name) => readFileSync(join(dir, name));
const receipt = JSON.parse(read(inspected, 'receipt.json'));
assert.equal(receipt.status, 'passed');
assert.equal(receipt.packManifest, baseline.pins.pulsePackManifest);
assert.deepEqual(receipt.packages, JSON.parse(read(ordinary, 'receipt.json')).packages);
const cache = receipt.packages.find(p => p.name === '@pulse-compute/fastly-cache');
assert.equal(hash('sha256', read(inspected, cache.tarball)), cache.sha256);
assert.deepEqual(receipt.rejections.map(r => r.example), [
  'inspect-plain-grant', 'inspect-short-grant', 'ordinary-inspect-grant'
]);
assert(receipt.rejections.every(r => r.code === 'PULSE_HOST_EXTENSION_BINDING'));
const report = read(inspected, 'freshness.json');
assert.equal(hash('sha256', report), receipt.freshness.report);
const { wasm, cases, local } = JSON.parse(report);
assert.equal(local.status, 'passed');
assert.equal(local.sha256, baseline.tools.viceroySha256);
const added = ['get_age_ns', 'get_max_age_ns'];
const core = [...baseline.importSets.optional.fastly_cache, ...added].sort();
const builds = {};
for (const guest of ['inspect', 'inspectRequired']) {
  const binary = read(inspected, guest + '/main.wasm');
  const row = receipt.builds.find(b => b.example === guest);
  assert.equal(hash('sha256', binary), wasm[guest]);
  assert.equal(row.wasm, wasm[guest]);
  assert.equal(row.pin, grants[guest]['lookup+fill']);
  const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(binary)));
  assert.deepEqual(imports, { ...baseline.importSets.optional, fastly_cache: core });
  const checks = cases.filter(c => c.guest === guest);
  assert.equal(checks.length, 18);
  const warm = local.hits.find(h => h.guest === guest);
  assert.equal(BigInt(warm.ageNs) + BigInt(warm.remainingNs), 30000000000n);
  assert.equal(warm.maxAgeNs, '30000000000');
  for (const op of added) assert(checks.some(c => c.events.includes(op) && c.readings));
  for (const { events } of checks) {
    assert.equal(events.filter(e => e === 'start').length, 1);
    for (const op of added) assert(events.filter(e => e === op).length <= 1);
  }
  builds[guest] = { bytes: binary.length, sha256: row.wasm, grant: row.pin, controlledCases: checks.length };
}

console.log(JSON.stringify({
  pulse: baseline.pins.pulse, cacheTarball: cache.sha256, builds, added,
  coverage: { implemented: new Set(core).size, adjusted: baseline.summary.adjusted, full: baseline.summary.full },
  rejectedGrants: receipt.rejections.map(r => r.example), local
}, null, 2));

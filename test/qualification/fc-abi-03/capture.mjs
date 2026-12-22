import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grants from '../../lookup-grants.json' with { type: 'json' };
import baseline from '../fc-abi-00/baseline.json' with { type: 'json' };
import { importsByModule } from '../fc-abi-00/inventory.mjs';
import { score } from './score.mjs';
import { windowPins, windowFill } from './window.mjs';

const [, , ordinary, stock, fixture, hosted] = process.argv;
assert(hosted, 'Usage: node capture.mjs ORDINARY STOCK WINDOW HOSTED');
const control = fileURLToPath(new URL('../fc-abi-01/ordinary.mjs', import.meta.url));
execFileSync(process.execPath, [control, ordinary]);
const read = (dir, name) => readFileSync(join(dir, name));
const json = (dir, name) => JSON.parse(read(dir, name));
const original = json(ordinary, 'receipt.json').packages;
const added = ['get_hits', 'get_stale_while_revalidate_ns'];
const core = [...baseline.importSets.optional.fastly_cache, 'get_age_ns', 'get_max_age_ns', ...added].sort();
const cache = '@pulse-compute/fastly-cache';
const stockLookup = {};

function installed(dir, window) {
  const receipt = json(dir, 'receipt.json');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.packManifest, baseline.pins.pulsePackManifest);
  const pulse = packages => packages.filter(p => p.name !== cache);
  assert.deepEqual(pulse(receipt.packages), pulse(original));
  if (!window) assert.deepEqual(receipt.packages, original);
  const pkg = receipt.packages.find(p => p.name === cache);
  assert.equal(hash('sha256', read(dir, pkg.tarball)), pkg.sha256);
  const rejected = receipt.rejections.map(r => r.example);
  assert.deepEqual(rejected, window ? ['window-stock-grant'] : [
    'inspect-plain-grant', 'inspect-previous-grant', 'inspect-short-grant', 'ordinary-inspect-grant'
  ]);
  assert(receipt.rejections.every(r => r.code === 'PULSE_HOST_EXTENSION_BINDING'));
  const report = read(dir, 'freshness.json');
  assert.equal(hash('sha256', report), receipt.freshness.report);
  const { wasm, cases, local } = JSON.parse(report);
  assert.equal(local.status, 'passed');
  assert.equal(local.sha256, baseline.tools.viceroySha256);
  const builds = {};
  for (const guest of ['inspect', 'inspectRequired']) {
    const binary = read(dir, guest + '/main.wasm');
    const row = receipt.builds.find(b => b.example === guest);
    assert.equal(hash('sha256', binary), wasm[guest]);
    assert.equal(row.wasm, wasm[guest]);
    assert.equal(row.pin, window ? windowPins[guest] : grants[guest]['lookup+fill']);
    const manifest = json(dir, guest + '/manifest.json').hostExtensions;
    assert.equal(manifest.finalWasmSha256, row.wasm);
    const contribution = name => manifest.contributions.find(c => c.id === cache + ':' + name);
    if (window) {
      assert.deepEqual(contribution('lookup'), stockLookup[guest]);
      assert.equal(contribution('fill').definition.runtimeSha256, windowFill);
    } else stockLookup[guest] = contribution('lookup');
    const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(binary)));
    assert.deepEqual(imports, { ...baseline.importSets.optional, fastly_cache: core,
      wasi_snapshot_preview1: ['clock_time_get', 'environ_get', 'environ_sizes_get'] });
    const checks = cases.filter(c => c.guest === guest);
    assert.equal(checks.length, 28);
    for (const { events, observed } of checks) {
      assert.equal(events.filter(e => e === 'start').length, 1);
      for (const op of added) assert.equal(events.filter(e => e === op).length, observed ? 1 : Number(events.includes('get_age_ns')));
    }
    const warm = local.hits.find(h => h.guest === guest);
    assert.equal(warm.hits, 'unavailable');
    assert.equal(warm.staleWhileRevalidateNs, 'unavailable');
    builds[guest] = { bytes: binary.length, sha256: row.wasm, grant: row.pin,
      lookup: contribution('lookup').sha256, controlledCases: checks.length };
  }
  return { cacheTarball: pkg.sha256, builds, rejected, local };
}

const reader = installed(stock, false);
const writerFixture = installed(fixture, true);
const run = json(hosted, 'service.json');
assert.deepEqual(run.verified, [1, 2]);
assert.deepEqual(run.wasm, [reader.builds.inspect.sha256, writerFixture.builds.inspectRequired.sha256]);
assert(run.deleted && run.absent);
assert.deepEqual(Object.keys(run.propagation), ['1', '2']);
for (const n of Object.values(run.propagation)) assert(Number.isInteger(n) && n >= 0 && n < 30);
const summary = score(run.samples);
console.log(JSON.stringify({
  pulse: baseline.pins.pulse, added,
  coverage: { implemented: new Set(core).size, adjusted: baseline.summary.adjusted, full: baseline.summary.full },
  reader, writerFixture,
  hosted: { wasm: run.wasm, retired: true, propagation: run.propagation, summary, samples: run.samples }
}, null, 2));

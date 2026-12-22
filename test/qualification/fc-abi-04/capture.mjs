// Usage: node capture.mjs ORDINARY_RESULTS FRESHNESS_RESULTS METADATA_RESULTS
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grants from '../../lookup-grants.json' with { type: 'json' };
import baseline from '../fc-abi-00/baseline.json' with { type: 'json' };
import { importsByModule } from '../fc-abi-00/inventory.mjs';

const [, , ordinary, legacy, metadata] = process.argv;
assert(metadata, 'Expected ordinary, freshness and metadata installed results');
const read = (dir, file) => readFileSync(join(dir, file));
const receipt = dir => JSON.parse(read(dir, 'receipt.json'));
const control = fileURLToPath(new URL('../fc-abi-01/ordinary.mjs', import.meta.url));
execFileSync(process.execPath, [control, ordinary]);
const original = receipt(ordinary);
const cache = original.packages.find(p => p.name === '@pulse-compute/fastly-cache');
const added = 'get_user_metadata';
const core = [...baseline.importSets.optional.fastly_cache, 'get_age_ns', 'get_max_age_ns',
  'get_hits', 'get_stale_while_revalidate_ns', added].sort();

function verify(dir, suite) {
  const r = receipt(dir);
  const writing = suite === 'metadata';
  assert.equal(r.status, 'passed');
  assert.equal(r.packManifest, baseline.pins.pulsePackManifest);
  assert.deepEqual(r.packages, original.packages);
  assert.equal(hash('sha256', read(dir, cache.tarball)), cache.sha256);
  const raw = read(dir, suite + '.json');
  assert.equal(hash('sha256', raw), r[suite].report);
  const { wasm, cases, local } = JSON.parse(raw);
  assert.equal(local.status, 'passed');
  assert.equal(local.sha256, baseline.tools.viceroySha256);
  const rejected = r.rejections.map(row => row.example);
  assert.deepEqual(rejected, writing ? ['metadata-plain-fill', 'plain-metadata-fill', 'metadata-short-wait']
    : ['inspect-plain-grant', 'inspect-previous-grant', 'inspect-short-grant', 'ordinary-inspect-grant']);
  assert(r.rejections.every(row => row.code === 'PULSE_HOST_EXTENSION_BINDING'));
  const builds = {};
  for (const guest of ['inspect', 'inspectRequired']) {
    const binary = read(dir, guest + '/main.wasm');
    const row = r.builds.find(b => b.example === guest);
    assert.equal(hash('sha256', binary), wasm[guest]);
    assert.equal(row.wasm, wasm[guest]);
    assert.equal(row.pin, grants[guest][writing ? 'lookup+fillWithMetadata' : 'lookup+fill']);
    const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(binary)));
    assert.deepEqual(imports.fastly_cache, core);
    const checks = cases.filter(c => c.guest === guest);
    assert.equal(checks.length, writing ? 29 : 28);
    for (const { events } of checks) {
      assert.equal(events.filter(e => e === 'start').length, 1);
      assert.equal(events.filter(e => e === added).length, Number(events.includes('get_age_ns')));
      if (events.includes('body')) assert(events.indexOf(added) < events.indexOf('body'));
    }
    if (writing) {
      const byName = name => checks.find(c => c.name === name);
      assert.equal(byName('exact read').body, 'matched');
      assert.equal(byName('different validator').body, 'mismatch');
      assert.equal(byName('exact write').body, 'filled');
      assert.deepEqual(byName('reject oversize').events.slice(-2), ['cancel', 'close']);
      for (const name of ['absent', 'empty', 'wrong revision', 'unknown version', 'truncated', 'oversized success']) {
        assert.equal(byName(name).body, 'text-only');
      }
      assert.deepEqual(local.hits.filter(h => h.guest === guest).map(h => [h.path, h.result]),
        [['/cold', 'filled'], ['/warm', 'matched']]);
    } else assert.equal(local.hits.find(h => h.guest === guest).maxAgeNs, '30000000000');
    builds[guest] = { sha256: row.wasm, bytes: binary.length, grant: row.pin, controlledCases: checks.length };
  }
  return { builds, rejected, local };
}

console.log(JSON.stringify({
  pulse: baseline.pins.pulse, cacheTarball: cache.sha256, added, core,
  coverage: { implemented: new Set(core).size, adjusted: baseline.summary.adjusted, full: baseline.summary.full },
  ordinary: { boundary: original.boundary.cases, transactions: original.transactions.scenarios },
  textOnly: verify(legacy, 'freshness'), metadata: verify(metadata, 'metadata')
}, null, 2));

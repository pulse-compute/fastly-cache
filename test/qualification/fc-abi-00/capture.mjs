// Run after the *pinned* installed suite. The output omits paths, process timings,
// request IDs and which of two equivalent followers won a remiss.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verify } from '../../transactions/trace.cjs';
import { coverage, importsByModule, parseWitx } from './inventory.mjs';

const [, , output, witxFile] = process.argv;
assert(output && witxFile, 'Usage: node capture.mjs INSTALLED_RESULTS cache.witx');
const pins = {
  cache: '415d42b575b591d1f930a88d6d89f26d99d8f533',
  pulse: '6baa703cc1a31aa8df58688506ef6f005286d46c',
  pulsePackManifest: '4b5ee9cc9c366388f18c7cdeefc9e0f240d3b8016b6da2886d04e115f77632e0',
  cacheTarball: 'f99b1a5bb0624e14b74792969c2df5062003defd87f482f2c9497dcf66fb89c6',
  viceroyAbi: '37aca793446b1a1cc572a66118e75577b4d61406',
  witxSha256: 'e4ec663410f873159e46831d647e69a48ee73fe79fa6430c99a8c3b89c0c0828'
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = path => execFileSync('git', ['show', pins.cache + ':' + path], { cwd: import.meta.dirname });
function file(path, digest) {
  const bytes = readFileSync(join(output, path));
  assert.equal(sha(bytes), digest, path);
  return bytes;
}
const witx = readFileSync(witxFile);
assert.equal(sha(witx), pins.witxSha256, 'pinned cache.witx');
const abi = parseWitx(witx.toString());
const grants = JSON.parse(source('test/lookup-grants.json'));
const receipt = JSON.parse(readFileSync(join(output, 'receipt.json')));
assert.equal(receipt.status, 'passed');
assert.equal(receipt.packManifest, pins.pulsePackManifest);
assert.equal(receipt.transactions.status, 'passed', 'Viceroy required');
const tx = JSON.parse(file('transactions.json', receipt.transactions.report));
const boundary = JSON.parse(file('boundary.json', receipt.boundary.report));
assert.equal(boundary.status, 'passed');
assert.equal(boundary.recovery.status, 'passed');
assert.equal(boundary.recovery.sha256, tx.sha256);
assert.equal(boundary.cases.length, 70);
assert.equal(tx.scenarios.length, 12);
assert.equal(receipt.rejections.length, 9);
const packages = receipt.packages.map(({ name, version, sha256 }) => ({ name, version, sha256 }));
assert.equal(new Set(packages.map(p => p.name)).size, 21);
const cache = receipt.packages.find(p => p.name === '@pulse-compute/fastly-cache');
assert.equal(cache.sha256, pins.cacheTarball);
file(cache.tarball, pins.cacheTarball);

const builds = {};
const importSets = {};
function record(id, binary, details) {
  assert(!Object.hasOwn(builds, id), 'duplicate build ' + id);
  const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(binary)));
  const key = Object.keys(importSets).find(k => JSON.stringify(importSets[k]) === JSON.stringify(imports)) ?? id;
  importSets[key] = imports;
  builds[id] = { bytes: binary.length, sha256: sha(binary), importSet: key, ...details };
}

for (const row of [receipt.isolation.control, ...receipt.builds, ...receipt.transactions.controls]) {
  const id = row.example;
  const binary = file(id + '/main.wasm', row.wasm);
  assert.equal(binary.length, row.bytes);
  const app = file(id + '/app.ts', row.source);
  if (id === 'optional' || id === 'required') assert.deepEqual(app, source('examples/' + id + '.ts'));
  const manifest = JSON.parse(file(id + '/manifest.json', row.manifest));
  assert.equal(manifest.primaryArtifact.sha256, row.wasm);
  const budgetMs = manifest.bindings.maxDurationMs;
  const lookup = manifest.hostExtensions?.contributions.find(c => c.definition.operation === 'lookup');
  if (lookup) {
    const profile = id.startsWith('required') ? 'lookupRequired' : 'lookup';
    const set = id === 'cancel' ? 'lookup+cancel' : 'lookup+fill';
    assert.equal(row.pin, grants[profile][set], id + ' grant');
    const { capMs, reserveMs } = lookup.definition.wait;
    assert.equal(capMs, profile === 'lookup' ? 150 : 1000);
    assert.equal(reserveMs, 250);
    assert.equal(budgetMs, id.endsWith('-skip') ? 250 : profile === 'lookup' ? 1000 : 4000);
    record(id, binary, { profile, capMs, reserveMs, budgetMs, grant: row.pin });
  } else {
    assert(['absent', 'plain', 'unused'].includes(id));
    record(id, binary, { budgetMs });
  }
}
for (const id of ['probe', 'cache-only']) {
  assert.equal(boundary.returningSha256, grants.lookup['lookup+fill+cancel']);
  record(id, file(id + '.wasm', boundary.wasm[id]), { instrumented: true, grant: boundary.returningSha256 });
}
for (const [id, digest] of Object.entries(boundary.wasm)) assert.equal(builds[id].sha256, digest);

const callsByPath = {};
const scenarios = tx.scenarios.map(({ id, mode, capMs, requests }) => {
  assert.equal(tx.wasm[id], builds[id].sha256, id + ' trace identity');
  assert.equal(capMs, boundary.capsMs[id.split('-')[0]]);
  const results = requests.map(row => {
    assert(row.done);
    verify(row, [row.kind]);
    // trace.cjs only retains these two provider calls alongside fastly_cache.
    const calls = row.calls.filter(c => c !== 'select' && c !== 'send_downstream');
    callsByPath[row.kind] ??= calls;
    assert.deepEqual(calls, callsByPath[row.kind]);
    return [row.kind, row.status, row.body];
  });
  return { id, mode, results: results.sort() };
});
const evidence = { abi, builds, importSets, callsByPath, scenarios };
const summary = coverage(evidence);

// Static option selection is separate from hostcall execution. The installed
// boundary suite also checks the lookup/write masks and required max age.
const lookup = source('runtime/lookup.as.ts').toString();
const fill = source('runtime/fill.as.ts').toString();
assert(lookup.includes('__fastly_cache_lookup(changetype<usize>(bytes), bytes.byteLength, 0, ptr, ptr+16)'));
assert(lookup.includes('__fastly_cache_lookup_get_body(h, 0, ptr, ptr+24)'));
assert(fill.includes('__fastly_cache_fill(h, 64, ptr, ptr+120)'));
assert(fill.includes('store<u64>(ptr+48, bytes.byteLength)'));
assert(fill.includes('store<u64>(ptr, u64(ttl) * 1000000000)'));
const options = {
  transaction_lookup_async: { mask: 0, flags: [] },
  get_body: { mask: 0, flags: [] },
  transaction_insert: { mask: 64, flags: ['length'], required: ['max_age_ns'] }
};
const tests = {
  status: receipt.status, boundaryCases: boundary.cases.length, recovery: boundary.recovery.requests,
  waitChecks: boundary.cases.filter(row => [
    'optional timeout', 'required timeout', 'required delayed sibling', 'required shortened allowance',
    'required just before cutoff', 'required at cutoff'
  ].includes(row.name)).map(({ name, ticks, elapsed, status, body }) =>
    ({ name, waitMs: ticks, elapsedNs: elapsed, status, body })),
  rejections: Object.fromEntries(receipt.rejections.map(r => [r.example, r.code])),
  javascript: receipt.javascript, transactions: scenarios.length,
  requests: scenarios.reduce((n, s) => n + s.results.length, 0)
};
const tools = { node: receipt.node, npm: receipt.npm, viceroy: tx.version, viceroySha256: tx.sha256 };
console.log(JSON.stringify({ pins, tools, summary, options, tests, packages, grants, ...evidence }, null, 2));

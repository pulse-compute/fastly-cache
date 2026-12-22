import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowFill } from './qualification/fc-abi-03/window.mjs';
import grants from './lookup-grants.json' with { type: 'json' };

export const cache = '@pulse-compute/fastly-cache';
// Reviewed sets. Never compute permission from the installed package.
export const grant = grants.lookup['lookup+fill'];
const requiredGrant = grants.lookupRequired['lookup+fill'];
const cancelGrant = grants.lookup['lookup+cancel'];
// @outside/bounded-cache-fixture lookup + fill at Pulse fdfbd339.
const fixtureGrant = 'fe3f9021d209782ef48b0d651f73672b709991cd0d1ef443d5748a92cb0a304b';
const inspectionDigest = 'df923214cae9fa7e8ec33fdd94a9398a23df0ce66051038ba430b8df21f6e7b8';
const metadataDigest = 'b67e899605326580b278addb730d11b968da40eaa8a0f0236ba6258407442b6b';
import refreshPins from './refresh-grants.json' with { type: 'json' };
const refreshDigests = {
  lookup: 'ff6a23ed1c8a0ed15cefcea242a662acd2406bdf6f976824826fa091e7f3a790',
  fill: '298b55fa9ae2732699aa82a5ef215da4c02b0f2602e74c043beb46d7f1ab41b6'
};
const runtime = {
  owner: '19fcc27382e66b0e6411327f3bf23a7b67a084cf8ce23efb799765ae11e567d7',
  refresh: 'ca15b3a61499989d7987ef6f0f99a19cd6ebb315112ec8f5643bc74b966c71d3',
  metadata: 'f72eadd326555602c2969c761319fd2f991a3fb57e8c8307dc477e22e1fcd1cd',
  inspect: 'ddb0a38abf8e1badf0d7e8f08d16ba92ec474d2ef9135374226a19e5afcc7dce',
  lookup: '13173d765be09b8e412dc4ac70e3d079f95d06c776515b6c57c6fc7a908dc7f9',
  fill: '65ce0c73c2bb9d04085ad2d3c40a501c4ba5bdcb22ad18d85d27a2f104f10c73',
  cancel: '695155db94e317f6476ed34ff28c8cda572364058b41ceb926e1a6e0e0e448df'
};

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const optional = source('../examples/optional.ts');
const required = source('../examples/required.ts');
const cancel = source('./cancel.ts'); // imports fill but never calls it
const plain = "export default async function handler(ctx){return ctx.text('plain');}";
const binding = 'PULSE_HOST_EXTENSION_BINDING';
export const observed = {
  id: 'observed', source: source('../examples/observed.ts'), mode: 'observed',
  pin: grants.lookupRequired['lookup+fill+cancel'], capMs: 1000, budget: 4000
};
const inspectSource = source('../examples/inspect.ts');
export const inspections = [
  { id: 'inspect', source: inspectSource, mode: 'inspect', pin: grants.inspect['lookup+fill'] },
  { id: 'inspectRequired', source: inspectSource.replace('{ inspect,', '{ inspectRequired as inspect,'),
    mode: 'inspect', pin: grants.inspectRequired['lookup+fill'], capMs: 1000, budget: 4000 }
];
const metadataSource = source('./boundary/metadata.ts').replace('EXACT_LIMIT', 'x'.repeat(248) + 'é');
export const metadataReaders = inspections.map(test => ({
  ...test, metadata: true, pin: grants[test.id]['lookup+fillWithMetadata'],
  source: test.id === 'inspect' ? metadataSource : metadataSource.replace('{ inspect,', '{ inspectRequired as inspect,')
}));
const renewal = source('./boundary/refresh.ts');
export const refreshReaders = ['lookupForRefresh', 'lookupRequiredForRefresh'].map((id, i) => ({
  id, mode: 'refresh', pin: refreshPins[id]['lookup+fillWithMetadata+cancel+refresh'],
  capMs: i ? 1000 : 150, budget: i ? 4000 : 1000,
  source: i ? renewal.replace('{ lookupForRefresh,', '{ lookupRequiredForRefresh as lookupForRefresh,') : renewal
}));
export const authorityReader = { ...refreshReaders[1], id: 'authority', authority: true,
  source: source('../examples/refresh.ts') };
export const cases = [
  { id: 'optional', source: optional, mode: 'fill', pin: grant },
  { id: 'required', source: required, mode: 'fill', pin: requiredGrant, capMs: 1000, budget: 4000 },
  { id: 'cancel', source: cancel, mode: 'cancel', pin: cancelGrant },
  { id: 'plain', source: plain, mode: 'plain' },
  { id: 'unused', source: "import {lookup, lookupRequired, inspect, inspectRequired, lookupForRefresh, lookupRequiredForRefresh, refresh, fill, fillWithMetadata, cancel} from '@pulse-compute/fastly-cache'; " + plain, mode: 'plain' },
  // A grant for the prior 400 ms contract must not admit the 1000 ms wait.
  { id: 'required-previous-pin', source: required, budget: 4000,
    pin: 'e156d93e9078f1338cc827687b79220cda852c1692b1ca8ba65f9c4fc8a24695', error: binding },
  { id: 'required-short-pin', source: required, pin: grant, error: binding },
  { id: 'optional-long-pin', source: optional, pin: requiredGrant, error: binding },
  { id: 'missing', source: optional, error: binding },
  { id: 'altered', source: optional, pin: grant.slice(0, -1) + 'c', error: binding },
  { id: 'old-fixture', source: optional, pin: fixtureGrant, error: binding },
  { id: 'wrong-set', source: cancel, pin: grant, error: binding },
  { id: 'no-deadline', source: optional, pin: grant, noDeadline: true, error: binding },
  { id: 'node-native', source: optional, node: true, error: 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED' }
];

export function checkAdmission(test, manifest, report, imports, installedHash) {
  assert.equal(manifest.bindings.maxDurationMs, test.budget ?? 1000);
  const ext = manifest.hostExtensions;
  if (test.mode === 'plain') {
    assert.equal(ext, undefined);
    assert.deepEqual(report.hostContributions, []);
    assert.deepEqual(report.hostUseSites, []);
    assert.deepEqual(report.hostAudits, []);
    return;
  }
  const renewing = test.mode === 'refresh';
  const inspecting = renewing || test.mode === 'inspect';
  if (renewing) assert.equal(installedHash('owner'), runtime.owner);
  const ops = renewing ? ['cancel', 'fill', 'lookup', 'refresh'] : test.mode === 'observed' ? ['cancel', 'fill', 'lookup'] : ['lookup', inspecting ? 'fill' : test.mode].sort();
  if (inspecting) {
    assert.equal(installedHash('inspect'), runtime.inspect);
    assert.equal(installedHash('metadata'), runtime.metadata);
  }
  assert.equal(report.hostAudits.length, 1);
  const [audit] = report.hostAudits;
  assert.equal(audit.returningGrantSha256, test.pin);
  assert.deepEqual(audit.observedImports, imports);
  const types = { i32: 127, i64: 126 };
  assert.deepEqual(ext.observedImports, imports.map(({ module, name, kind, parameters, results }) =>
    ({ module, name, kind, signature: [parameters, results].map(list => list.map(t => types[t])) })));
  assert.deepEqual(ext.contributions, ext.importPolicy.contributions);
  assert.deepEqual(ext.contributions.map(c => c.id).sort(), ops.map(op => cache + ':' + op));
  assert.deepEqual(report.hostContributions.map(c => c.operation).sort(), ops);
  const uses = test.authority ? { lookup: 1, cancel: 1, fill: 1, refresh: 1 } : { lookup: 1, cancel: 2, fill: 2, refresh: 3 };
  assert.deepEqual(report.hostUseSites.map(s => s.contributionId).sort(),
    report.hostContributions.flatMap(c => Array(renewing ? uses[c.operation] : 1).fill(c.id)).sort());
  for (const row of report.hostContributions) {
    const op = row.operation;
    const digest = test.window && op === 'fill' ? windowFill : runtime[op];
    const declaration = ext.contributions.find(c => c.id === cache + ':' + op);
    for (const c of [row, declaration]) {
      assert.equal(c.package, cache);
      assert.equal(c.contractId, 'pulse.fastly-cache');
      assert.equal(c.service, 'returning.v1');
      assert.equal(c.target.targetId, 'fastly-compute-native');
      assert.equal(c.definition.operation, op);
      assert.equal(c.definition.runtimeSha256, renewing ? (refreshDigests[op] ?? digest) : inspecting && op === 'lookup' ? inspectionDigest
        : test.metadata && op === 'fill' ? metadataDigest : digest);
    }
    assert.equal(row.contributionId, declaration.id);
    assert.equal(row.sourceSha256, declaration.sha256);
    assert.deepEqual(row.definition, declaration.definition);
    assert.equal(installedHash(op), digest);
    assert.deepEqual(row.definition.wait, op === 'lookup'
      ? { version: 'bounded-wait.v1', capMs: test.capMs ?? 150, reserveMs: 250 } : undefined);
  }
}

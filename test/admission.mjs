import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const cache = '@pulse-compute/fastly-cache';
// Reviewed sets. Never compute permission from the installed package.
export const grant = 'cfb88c781a1d0b92e4f4289d207340de0d2bed1ec433949c460d31bb6125cf3d';
const cancelGrant = '25e2a3be52823a740e04e5eedf14d7f5a7f626f8acd3181769a3779100e5bc86';
// @outside/bounded-cache-fixture lookup + fill at Pulse fdfbd339.
const fixtureGrant = 'fe3f9021d209782ef48b0d651f73672b709991cd0d1ef443d5748a92cb0a304b';
const runtime = {
  lookup: '13173d765be09b8e412dc4ac70e3d079f95d06c776515b6c57c6fc7a908dc7f9',
  fill: '65ce0c73c2bb9d04085ad2d3c40a501c4ba5bdcb22ad18d85d27a2f104f10c73',
  cancel: '695155db94e317f6476ed34ff28c8cda572364058b41ceb926e1a6e0e0e448df'
};

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const optional = source('../examples/optional.ts');
const cancel = source('./cancel.ts'); // imports fill but never calls it
const plain = "export default async function handler(ctx){return ctx.text('plain');}";
const binding = 'PULSE_HOST_EXTENSION_BINDING';
export const cases = [
  { id: 'optional', source: optional, mode: 'fill', pin: grant },
  { id: 'required', source: source('../examples/required.ts'), mode: 'fill', pin: grant },
  { id: 'cancel', source: cancel, mode: 'cancel', pin: cancelGrant },
  { id: 'plain', source: plain, mode: 'plain' },
  { id: 'unused', source: "import {lookup, fill, cancel} from '@pulse-compute/fastly-cache'; " + plain, mode: 'plain' },
  { id: 'missing', source: optional, error: binding },
  { id: 'altered', source: optional, pin: grant.slice(0, -1) + 'c', error: binding },
  { id: 'old-fixture', source: optional, pin: fixtureGrant, error: binding },
  { id: 'wrong-set', source: cancel, pin: grant, error: binding },
  { id: 'no-deadline', source: optional, pin: grant, noDeadline: true, error: binding },
  { id: 'node-native', source: optional, node: true, error: 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED' }
];

export function checkAdmission(test, manifest, report, imports, installedHash) {
  const ext = manifest.hostExtensions;
  if (test.mode === 'plain') {
    assert.equal(ext, undefined);
    assert.deepEqual(report.hostContributions, []);
    assert.deepEqual(report.hostUseSites, []);
    assert.deepEqual(report.hostAudits, []);
    return;
  }
  const ops = ['lookup', test.mode].sort();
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
  assert.deepEqual(report.hostUseSites.map(s => s.contributionId).sort(), report.hostContributions.map(c => c.id).sort());
  for (const row of report.hostContributions) {
    const op = row.operation;
    const declaration = ext.contributions.find(c => c.id === cache + ':' + op);
    for (const c of [row, declaration]) {
      assert.equal(c.package, cache);
      assert.equal(c.contractId, 'pulse.fastly-cache');
      assert.equal(c.service, 'returning.v1');
      assert.equal(c.target.targetId, 'fastly-compute-native');
      assert.equal(c.definition.operation, op);
      assert.equal(c.definition.runtimeSha256, runtime[op]);
    }
    assert.equal(row.contributionId, declaration.id);
    assert.equal(row.sourceSha256, declaration.sha256);
    assert.deepEqual(row.definition, declaration.definition);
    assert.equal(installedHash(op), runtime[op]);
    assert.deepEqual(row.definition.wait, op === 'lookup'
      ? { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 } : undefined);
  }
}

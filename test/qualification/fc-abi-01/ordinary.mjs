// Compare an unmodified installed consumer against FC-ABI-00 after introducing a probe.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import baseline from '../fc-abi-00/baseline.json' with { type: 'json' };
import { importsByModule } from '../fc-abi-00/inventory.mjs';
import { calls } from './matrix.mjs';

const read = file => readFileSync(join(process.argv[2], file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = JSON.parse(read('receipt.json'));
assert.equal(receipt.status, 'passed');
assert.equal(receipt.packManifest, baseline.pins.pulsePackManifest);
assert.equal(receipt.transactions.status, 'passed');
assert.equal(hash(read('transactions.json')), receipt.transactions.report);
const tx = JSON.parse(read('transactions.json'));
for (const id of ['optional', 'required']) {
  const original = baseline.builds[id];
  const row = receipt.builds.find(r => r.example === id);
  const binary = read(id + '/main.wasm');
  assert.equal(hash(binary), original.sha256);
  assert.equal(tx.wasm[id], original.sha256);
  assert.equal(row.pin, original.grant);
  const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(binary)));
  assert.deepEqual(imports, baseline.importSets[original.importSet]);
  const runs = tx.scenarios.filter(s => s.id === id || s.id.startsWith(id + '-'));
  assert.equal(runs.length, 5);
  for (const run of runs) {
    for (const request of run.requests) assert(!request.calls.some(name => calls.includes(name)));
  }
  console.log(id, binary.length, 'bytes, unchanged binary, grant and imports, no probe calls');
}

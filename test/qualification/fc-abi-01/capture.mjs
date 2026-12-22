import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkImports, checkTrace, summarize } from './matrix.mjs';

const root = process.argv[2];
assert(root, 'Usage: node capture.mjs RUN_DIRECTORY');
const read = name => readFileSync(join(root, name));
const json = name => JSON.parse(read(name));
const digest = data => createHash('sha256').update(data).digest('hex');
const wasm = read('probe.wasm');
const sha256 = digest(wasm);
checkImports(new WebAssembly.Module(wasm));
assert.equal(sha256, read('local.sha256').toString().trim());
const journal = json('service.json');
assert.equal(journal.wasm, sha256);
assert(journal.verified && journal.deleted && journal.absent, 'Unverified package or cleanup');
const local = json('local.json');
const hosted = [0, 1, 2].map(i => json('hosted-' + i + '.json'));
checkTrace(read('local.log').toString(), local);
const summary = summarize(local, hosted);
const source = digest(readFileSync(new URL('probe.as.ts', import.meta.url)));
console.log(JSON.stringify({
  source, sha256, bytes: wasm.length, assemblyscript: '0.28.18', viceroy: '0.22.0',
  verifiedRetirement: true, summary, local, hosted
}, null, 2));

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkIndex } from './verify.cjs';
import { grant } from '../../admission.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => readFileSync(new URL(file, import.meta.url));

test('FC-G1 retains the historical guest inputs and the reviewed runtime', () => {
  const pins = JSON.parse(read('./pins.json'));
  const frozen = read('../fcq-00/freeze.json');
  assert.equal(hash(frozen), pins.evidence.freezeSha256);
  const { candidate } = JSON.parse(frozen);
  assert.equal(candidate.tarball, pins.cache.archiveSha256);
  assert.equal(candidate.grant, pins.cache.grants.lookupFillCancel);
  assert.equal(grant, pins.cache.grants.lookupFill);
  assert.equal(Object.keys(pins.pulse.packages).length, 20);
  for (const op of ['lookup', 'fill', 'cancel']) {
    assert.equal(hash(read('../../../runtime/' + op + '.as.ts')), pins.cache.runtimes[op]);
  }
});

test('FC-G1 rejects changed, missing, extra and linked files and a rewritten index', t => {
  const root = mkdtempSync(join(tmpdir(), 'fc-g1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'guests'));
  const guest = join(root, 'guests/a.wasm');
  const index = join(root, 'index.json');
  const expected = JSON.stringify({ 'guests/a.wasm': hash('original') });
  const check = () => checkIndex(root, hash(expected));
  writeFileSync(index, expected);
  assert.throws(check, /missing/);
  writeFileSync(guest, 'original');
  assert.equal(check()['guests/a.wasm'], hash('original'));
  writeFileSync(join(root, 'extra'), 'x');
  assert.throws(check, /unexpected/);
  rmSync(join(root, 'extra'));
  writeFileSync(guest, 'changed');
  assert.throws(check, /changed/);
  rmSync(guest);
  symlinkSync(index, guest);
  assert.throws(check, /regular file/);
  writeFileSync(index, '{}');
  assert.throws(check, /unrecognized evidence index/);
});

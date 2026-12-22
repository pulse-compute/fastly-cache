// Repack a private fixture with only the insert options changed. Never alter
// the checkout, installed package, or plain reader grants.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const windowFill = 'af1dbd45636fdba929d8bce6ae9fd3ea6da5f03d02037882165adb9c25db9d2b';
export const windowPins = {
  inspect: 'dadc742b99ab6dd6b24481adb54c071573ad28f34d2d3b70560268105838233b',
  inspectRequired: '0b6ddf644a21d53b9d68eefffab6c24b964c754053053c7c9a99c2eadf3a6adb'
};

export function fixtureRoot(root, temp) {
  const dir = join(temp, 'window');
  mkdirSync(dir);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json')));
  for (const file of ['package.json', ...manifest.files]) {
    const name = file === 'runtime/*.as.ts' ? 'runtime' : file;
    cpSync(join(root, name), join(dir, name), { recursive: true });
  }
  const file = join(dir, 'runtime/fill.as.ts');
  const lines = readFileSync(file, 'utf8').split('  if (__fastly_cache_fill(h, 64,');
  assert.equal(lines.length, 2);
  writeFileSync(file, lines.join('  store<u64>(ptr+32, 120000000000)\n  if (__fastly_cache_fill(h, 64 | 16,'));
  return dir;
}

export function withWindow(test) {
  const source = test.source.replace('highlight:r1', 'highlight:r2')
    .replaceAll("'cache-control':", "'x-window-fixture': '120', 'cache-control':");
  return { ...test, source, window: true, pin: windowPins[test.id] };
}

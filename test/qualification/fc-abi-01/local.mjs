// Run with Node 24, AssemblyScript 0.28.18 and Viceroy 0.22.0.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkSample, checkTrace, checkImports } from './matrix.mjs';

const [, , compiler, runtime, directory] = process.argv;
assert(directory, 'Usage: node local.mjs ASC_JS VICEROY NEW_DIRECTORY');
const root = resolve(directory);
const binary = resolve(root, 'probe.wasm');
const env = { ...process.env, NO_COLOR: '1', RUST_LOG: 'viceroy_lib=trace,viceroy=trace' };
delete env.FASTLY_API_TOKEN;
const asc = (...args) => execFileSync(process.execPath, [resolve(compiler), ...args],
  { cwd: import.meta.dirname, env, encoding: 'utf8' });
assert.match(asc('--version'), /\b0\.28\.18\b/);
assert.match(execFileSync(runtime, ['--version'], { env, encoding: 'utf8' }), /\b0\.22\.0\b/);
mkdirSync(root, { mode: 0o700 });
asc('probe.as.ts', '--runtime', 'stub', '--use', 'abort=', '-O', '-o', binary);
const wasm = readFileSync(binary);
checkImports(new WebAssembly.Module(wasm));
const digest = createHash('sha256').update(wasm).digest('hex');
writeFileSync(resolve(root, 'fastly.toml'), 'manifest_version = 3\nname = "fc-abi-01"\nlanguage = "other"\n');
const server = spawn(resolve(runtime), ['--addr', '127.0.0.1:0', '-C', 'fastly.toml', 'probe.wasm'],
  { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
let log = '';
server.stdout.on('data', data => { log += data; });
const signal = AbortSignal.timeout(15000);
async function wait(pattern) {
  while (!pattern.test(log)) {
    assert.equal(server.exitCode, null, 'Viceroy exited');
    await once(server.stdout, 'data', { signal });
  }
}
try {
  const listener = /Listening on (http:\/\/127\.0\.0\.1:\d+)/;
  await wait(listener);
  const res = await fetch(log.match(listener)[1], { signal, headers: { 'x-abi-run': randomBytes(16).toString('hex') } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const sample = await res.json();
  await wait(/request completed in /);
  checkTrace(log, sample);
  checkSample(sample, 'local');
  writeFileSync(resolve(root, 'local.json'), JSON.stringify(sample));
  writeFileSync(resolve(root, 'local.sha256'), digest + '\n');
  console.log('Viceroy trace and responses verified', digest);
} finally {
  server.kill();
  writeFileSync(resolve(root, 'local.log'), log);
}

// Install the reviewed Pulse and standalone cache packs in a disposable
// consumer first. Never use a workspace or a registry fallback here.
import { readFileSync, mkdirSync, writeFileSync, symlinkSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { hash } from 'node:crypto';
import assert from 'node:assert/strict';

const base = resolve(process.argv[2]), out = resolve(process.argv[3]);
const grant = '40c8b25661e28ab25364ee39753bf001d8818784849a85ebdf78ecfc365d00d8';
const result = {
  endpoint: 'https://objects.example.invalid', bucket: 'test-result', region: 'us-east-1',
  backend: 'objects', accessKeyIdSecret: 'access', secretAccessKeySecret: 'secret',
  timeoutMs: process.argv[4] === 'loopback' ? 1500 : 200, maxTextBytes: 4096,
  readBudget: { verifyMs: 20, finalMs: 60, sendMs: 20, settleMs: 50 }
};
mkdirSync(out);
symlinkSync(join(base, 'node_modules'), join(out, 'node_modules'), 'dir');
copyFileSync(join(base, 'package.json'), join(out, 'package.json'));
copyFileSync(new URL('../../examples/required-origin.ts', import.meta.url), join(out, 'read.ts'));
writeFileSync(join(out, 'app.ts'), "import { Pulse } from '@pulse-compute/pulse';import handler from './read';const app = new Pulse({auto:true});app.get('/fill',handler);export default app;");
mkdirSync(join(out, '.pulse'));
const config = {
  pulse: { entry: 'app.ts', defaultProfile: 'local', strict: true, crypto: ['SHA-256','HMAC-SHA256'] },
  local: { host: 'fastly', target: 'native', outDir: 'out', fastly: { maxDurationMs: 20000,
    bindings: { returningSha256: grant, s3: { result } }, build: { name: 'required-read' } } }
};
writeFileSync(join(out, '.pulse/config.ts'), "import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((scope)=>(" +
  JSON.stringify(config) + '));');
const proc = spawnSync(process.execPath, ['--no-global-search-paths', 'node_modules/@pulse-compute/cli/bin/pulse.js', 'build', '--json'],
  { cwd: out, encoding: 'utf8', timeout: 120000, maxBuffer: 16777216 });
if (proc.error) throw proc.error;
if (proc.status !== 0) throw Error((proc.stdout || proc.stderr).slice(0, 2400));
assert.equal(JSON.parse(proc.stdout).status, 'built');
const wasm = readFileSync(join(out, 'out/bin/main.wasm'));
console.log(JSON.stringify({ grant, wasm: hash('sha256', wasm), bytes: wasm.length }));

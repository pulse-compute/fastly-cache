// Build a separate diagnostic from the same reviewed AssemblyScript as the
// installed required reader. Only its host adapters and test carrier differ.
const assert = require('node:assert/strict');
const { hash } = require('node:crypto');
const { readFileSync, writeFileSync, mkdirSync, copyFileSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { contribution } = require('../../../builder.cjs');
const [, , installed, directory, compiler] = process.argv;
const dir = resolve(directory);
const manifest = JSON.parse(readFileSync(join(installed, 'lookupRequiredForRefresh/manifest.json')));
const adapters = {
  cache_busy_handle_wait: 'hostWait', close_busy: 'hostDrop', get_state: 'hostState',
  transaction_cancel: 'hostCancel', close: 'hostClose', get_body: 'hostBody',
  transaction_insert: 'hostInsert', transaction_update: 'hostUpdate'
};
const contracts = {};
const modules = ['lookupRequiredForRefresh', 'fillWithMetadata', 'refresh', 'cancel'].map(name => {
  const { data, id } = contribution(name, true);
  const packed = manifest.hostExtensions.contributions.find(c => c.id === id);
  assert.equal(data.sha256, packed.sha256);
  assert.equal(hash('sha256', data.runtime), packed.definition.runtimeSha256);
  contracts[name] = packed.definition.runtimeSha256;
  const source = data.source.replace(/@external\("fastly_cache", "(\w+)"\) declare function (\w+)/g,
    (all, op, symbol) => name !== 'cancel' && adapters[op] ? all.replace(symbol, adapters[op]) : all);
  return source + data.runtime;
}).join('\n');
mkdirSync(dir, { mode: 0o700 });
const participant = readFileSync(join(__dirname, 'participant.as.ts'), 'utf8').replace('// RUNTIMES', () => modules);
for (const name of ['owner', 'follower']) writeFileSync(join(dir, name + '.ts'), participant);
copyFileSync(join(__dirname, 'overlap.as.ts'), join(dir, 'main.ts'));
const asc = (...args) => execFileSync(process.execPath, [resolve(compiler), ...args], { cwd: dir, encoding: 'utf8' });
assert.match(asc('--version'), /0\.28\.18/);
asc('main.ts', '--runtime', 'stub', '--use', 'abort=', '-O', '-o', 'overlap.wasm');
const wasm = readFileSync(join(dir, 'overlap.wasm'));
const record = { sha256: hash('sha256', wasm), bytes: wasm.length, contracts };
writeFileSync(join(dir, 'build.json'), JSON.stringify(record, null, 2) + '\n');
console.log(record);

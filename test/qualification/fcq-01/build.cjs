'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve, dirname, sep } = require('node:path');
const { verify } = require('../fcq-00/verify.cjs');
const { fields, instrument } = require('./instrument.cjs');

const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

function install(root, dir) {
  const lock = join(root, 'installed/package-lock.json');
  const dependencies = read(lock).packages[''].dependencies;
  fs.mkdirSync(join(dir, 'packs'));
  for (const row of read(join(root, 'installed/receipt.json')).packages) {
    const from = row.name === '@pulse-compute/fastly-cache' ? 'installed' : 'pack';
    fs.copyFileSync(join(root, from, row.tarball), join(dir, 'packs', row.tarball));
  }
  fs.copyFileSync(lock, join(dir, 'package-lock.json'));
  write(join(dir, 'package.json'), { name: 'installed-cache-check', private: true, dependencies,
    overrides: Object.fromEntries(Object.keys(dependencies).map(k => [k, '$' + k])) });
  execFileSync('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir });
}

function build(root, out, dir, frozen) {
  const asc = join(dir, 'node_modules/assemblyscript');
  const identity = { schema: 'fcq-01', scored: false, freeze: frozen.freezeSha256,
    compiler: read(join(asc, 'package.json')).version, fields, builds: [] };
  const excluded = new Set();
  for (const arm of frozen.acceptance.arms) {
    const pins = arm === 'historical' ? frozen.historical : frozen.candidate;
    for (const [ms, version] of Object.entries(pins.versions)) {
      const id = arm + '-' + ms;
      const source = join(root, arm, 'probe-' + ms + '.ts');
      const file = join(out, id + '.ts');
      const wasm = join(out, id + '.wasm');
      fs.writeFileSync(file, instrument(fs.readFileSync(source, 'utf8'), arm, Number(ms)));
      execFileSync(process.execPath, [join(asc, 'bin/asc.js'), id + '.ts', '--outFile', id + '.wasm',
        '--runtime', 'stub', '--noAssert', '--optimize', '--use', 'abort=' + id + '/__pulse_fastly_abort'],
      { cwd: out, timeout: 90000 });
      // Optimization can reorder imports. Compare the full multiset including signatures.
      execFileSync(process.execPath, ['--experimental-wasm-type-reflection', '-e', `
        const imports = path => WebAssembly.Module.imports(new WebAssembly.Module(require('node:fs').readFileSync(path)))
          .map(({module, name, kind, type}) => JSON.stringify([module, name, kind, type.parameters, type.results])).sort();
        require('node:assert/strict').deepEqual(imports(process.argv[1]), imports(process.argv[2]));
      `, wasm, source + '.wasm']);
      excluded.add(version.application).add(version.probe);
      identity.builds.push({ id, arm, budget: Number(ms), grant: pins.grant, parent: version.probeSource,
        source: sha(file), wasm: sha(wasm) });
    }
  }
  assert.equal(new Set([...excluded, ...identity.builds.map(b => b.wasm)]).size, 12);
  write(join(out, 'identity.json'), identity);
  return identity;
}

async function main() {
  assert.equal(process.argv.length, 4, 'Usage: node build.cjs FCQ00_ARTIFACTS NEW_OUTPUT');
  const [root, out] = process.argv.slice(2).map(p => resolve(p));
  const frozen = verify(root);
  const parent = fs.realpathSync(dirname(out));
  const frozenRoot = fs.realpathSync(root);
  assert(parent !== frozenRoot && !parent.startsWith(frozenRoot + sep),
    'Keep diagnostic output outside the frozen artifacts');
  fs.mkdirSync(out);
  const dir = fs.mkdtempSync(join(tmpdir(), 'fcq-01-'));
  try {
    install(root, dir);
    const identity = build(root, out, dir, frozen);
    assert.deepEqual(identity, require('./pins.json'));
    const req = createRequire(join(dir, 'consumer.cjs'));
    const cases = require('./boundary.cjs')(req, out, identity);
    write(join(out, 'boundary.json'), cases);
    if (process.env.PULSE_VICEROY_BIN) {
      const result = await require('./local.cjs')(req, dir, out, identity);
      write(join(out, 'local.json'), result);
    }
    console.log('Verified four unscored builds. Viceroy:', process.env.PULSE_VICEROY_BIN ? 'passed' : 'skipped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

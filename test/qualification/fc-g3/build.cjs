'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { verify } = require('../fc-g1/verify.cjs');
const { candidate } = require('../fcq-00/freeze.json');
const { budgetsMs } = require('./protocol.json');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Instrument only copies. Real operations still run in Viceroy except the
// explicitly withheld close calls. Mask a publish acknowledgement only after
// the host accepted the writer close.
function instrument(source) {
  function edit(site, replacement) {
    assert.equal(source.split(site).length, 2, 'changed probe site ' + site);
    source = source.replace(site, () => replacement);
  }
  const marker = 'if (readiness == 0 && signal.length) acknowledged = notifyPending()';
  edit(marker, marker + '\n  if (acknowledged == 1 && fault("pending")) unreachable()');
  edit('if (phase == 3) phaseVerified = stamp()', `if (phase == 3) {
    phaseVerified = stamp()
    if (fault("verify")) unreachable()
  }`);
  edit('pulseReturningCleanup(written ? pulseBodyClose(writer) : pulseBodyAbandon(writer))',
    'pulseReturningCleanup((written ? pulseBodyClose(writer) : pulseBodyAbandon(writer)) | i32(fault("lost")))');
  edit('const closed = __fastly_cache_lookup_close(h)\n  return pulseReturningCleanup(status | closed)',
    'const closed = fault("close") ? 1 : __fastly_cache_lookup_close(h)\n  return pulseReturningCleanup(status | closed)');
  edit('pulseReturningCleanup(__fastly_cache_lookup_close_busy(pending))',
    'pulseReturningCleanup(fault("drop") ? 1 : __fastly_cache_lookup_close_busy(pending))');
  return source + `
function fault(mode: string): bool {
  return __pulse_fastly_request_header_text("x-access").startsWith(mode + "-")
}
`;
}

function build(root, dir, output) {
  verify(root);
  const copy = (from, to) => fs.copyFileSync(join(root, from), join(dir, to));
  fs.mkdirSync(join(dir, 'packs'));
  copy('locks/cache.json', 'package-lock.json');
  copy('consumers/cache/package.json', 'package.json');
  for (const folder of ['bundle/packages', 'extensions']) {
    for (const name of fs.readdirSync(join(root, folder))) {
      if (name.startsWith('pulse-compute-') && name.endsWith('.tgz')) copy(folder + '/' + name, 'packs/' + name);
    }
  }
  fs.cpSync(join(root, 'npm-cache'), join(dir, 'npm-cache'), { recursive: true });
  execFileSync('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--cache', join(dir, 'npm-cache')], { cwd: dir, timeout: 90000 });
  const requireInstalled = createRequire(join(dir, 'package.json'));
  const cli = requireInstalled('@pulse-compute/provider-fastly/testing/fastly-cli');
  const builds = [];
  for (const budget of budgetsMs) {
    const parent = join(root, 'guests', 'probe-' + budget + '.ts');
    const id = 'interruption-' + budget;
    const file = join(output, id + '.ts');
    const wasm = join(output, id + '.wasm');
    const pins = candidate.versions[budget];
    assert.equal(hash(parent), pins.probeSource);
    assert.equal(hash(parent + '.wasm'), pins.probe);
    fs.writeFileSync(file, instrument(fs.readFileSync(parent, 'utf8')));
    execFileSync(process.execPath, [join(dir, 'node_modules/assemblyscript/bin/asc.js'), id + '.ts',
      '--outFile', id + '.wasm', '--runtime', 'stub', '--noAssert', '--optimize',
      '--use', 'abort=' + id + '/__pulse_fastly_abort'], { cwd: output, timeout: 90000 });
    execFileSync(process.execPath, ['--experimental-wasm-type-reflection', '-e', `
      const imports = file => WebAssembly.Module.imports(new WebAssembly.Module(require('node:fs').readFileSync(file)))
        .map(({module, name, kind, type}) => JSON.stringify([module, name, kind, type.parameters, type.results])).sort();
      require('node:assert/strict').deepEqual(imports(process.argv[1]), imports(process.argv[2]));
    `, wasm, parent + '.wasm']);
    builds.push({ budget, probe: pins.probe, parent: pins.probeSource, source: hash(file), diagnostic: hash(wasm) });
  }
  fs.writeFileSync(join(output, 'builds.json'), JSON.stringify(builds, null, 2) + '\n');
  return { cli, builds };
}
module.exports = { build, instrument, hash };

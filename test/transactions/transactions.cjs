'use strict';
// Run only inside the verified consumer with the packed provider's launcher.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const { join, resolve } = require('node:path');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const { observe, verify } = require('./trace.cjs');

const output = process.argv[2];
const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct',
  viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report = { version: launcher.inspection.version, sha256: hash(launcher.inspection.binary),
  wasm: {}, scenarios: [] };

async function scenario(id, mode, steps) {
  const wasmFile = id === 'probe' ? join(output, 'probe.wasm') : join(output, id, 'main.wasm');
  report.wasm[id] = hash(wasmFile);
  const gated = id.endsWith('-gate');
  const capMs = id.split('-')[0] === 'required' ? 1000 : 150;
  const manifestFile = resolve('fastly.toml');
  let service, origin, releaseAfterLine, gateCalls = 0;
  const entered = Promise.withResolvers();
  const requests = [];
  const abort = new AbortController();
  async function get([path, status, body, ...expected]) {
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]);
    const response = await fetch(service.baseUrl + path, { signal, redirect: 'error' });
    const text = await response.text();
    assert.deepEqual([response.status, text], [status, body], id + ' ' + mode + ' ' + path);
    requests.push({ path, status: response.status, body: text, expected });
  }
  try {
    const config = { name: 'cache-transactions' };
    if (gated || id === 'probe') {
      origin = http.createServer((req, res) => {
        // Viceroy may probe the origin root before serving any guest.
        if (req.url === '/') return res.end('ready');
        if (req.url === '/gate' && ++gateCalls === 1) return entered.resolve(res);
        res.writeHead(500).end();
      });
      origin.listen(0, '127.0.0.1');
      await once(origin, 'listening');
      config.backends = { origin: { url: 'http://127.0.0.1:' + origin.address().port + '/', useSni: false } };
    }
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig(config));
    service = await cli.startFastlyComputeServe({ launcher, manifestFile, wasmFile,
      env: { RUST_LOG: 'viceroy_lib=trace,viceroy=trace', NO_COLOR: '1' } });
    if (gated) {
      const [owner, first, second, warm] = steps;
      const leader = get(owner);
      const gate = await Promise.race([entered.promise, leader]);
      assert(gate, 'owner completed without holding the transaction');
      const waiting = [first[0], second[0]];
      const followers = Promise.all([get(first), get(second)]);
      // Release on observed ABI entry, never on a fixed launch delay.
      // For timeouts, keep the owner blocked until both responses arrive.
      async function release() {
        if (mode === 'timeout') await followers;
        const trace = await observe(service, rows => waiting.every(path => {
          const wait = rows.get(path)?.wait;
          return wait && (mode !== 'timeout' || wait.end);
        }), capMs);
        releaseAfterLine = trace.lines;
        assert(!gate.destroyed && !gate.writableEnded);
        if (mode === 'failure') gate.writeHead(503).end('failed');
        else gate.end('ok');
      }
      await Promise.all([leader, followers, release()]);
      await get(warm);
    } else {
      for (const step of steps) await get(step);
    }
    assert.equal(gateCalls, Number(gated));
    const trace = await observe(service, rows => steps.every(([path]) => rows.get(path)?.done), capMs);
    assert.equal(trace.requests.size, steps.length);
    const rows = requests.map(({ path, status, body, expected }) => {
      const row = trace.requests.get(path);
      return { ...row, status, body, kind: verify(row, expected) };
    });
    if (gated) {
      for (const path of ['/left', '/right']) {
        const { wait } = trace.requests.get(path);
        assert(wait.seq <= releaseAfterLine, 'wait must begin before owner release');
        assert.equal(wait.end.seq <= releaseAfterLine, mode === 'timeout');
      }
      assert.equal(rows.filter(r => r.kind === 'filled').length, 1, 'exactly one fill');
      for (const row of rows) {
        if (row.mutation) assert(row.mutation.seq > releaseAfterLine, 'mutation before origin release');
      }
    }
    report.scenarios.push({ id, mode, capMs, gateCalls, releaseAfterLine, requests: rows });
  } catch (error) {
    console.error('Failed transaction scenario', id, mode);
    throw error;
  } finally {
    abort.abort();
    origin?.closeAllConnections();
    origin?.close();
    if (service) await service.stop();
  }
}

async function main() {
  await scenario('cancel', 'cancel twice', [
    ['/first', 200, 'cancelled', 'cancelled'], ['/second', 200, 'cancelled', 'cancelled']
  ]);
  await scenario('probe', 'cancel then refill', [
    ['/cancel', 200, 'cancelled:claim:claim', 'cancelled'],
    ['/fill', 200, 'filled', 'filled'], ['/warm', 200, 'hit:Featured', 'hit']
  ]);
  for (const id of ['optional', 'required']) {
    const value = id === 'optional' ? 'Home / Featured' : 'Featured';
    const fallback = id === 'optional' ? [200, 'Home'] : [503, 'Unavailable'];
    const warm = ['/warm', 200, value, 'hit'];
    await scenario(id, 'cold and warm', [['/cold', 200, value, 'filled'], warm]);
    await scenario(id + '-skip', 'reserve only', [['/skip', ...fallback, 'skipped']]);
    for (const mode of ['publish', 'timeout', 'failure']) {
      const owner = mode === 'failure' ? [503, 'Origin failed', 'cancelled'] : [200, value, 'filled'];
      const follower = mode === 'timeout' ? [...fallback, 'timeout'] :
        mode === 'failure' ? [200, value, 'filled', 'hit'] : [200, value, 'hit'];
      await scenario(id + '-gate', mode, [
        ['/owner', ...owner], ['/left', ...follower], ['/right', ...follower], warm
      ]);
    }
  }
  fs.writeFileSync(join(output, 'transactions.json'), JSON.stringify(report, null, 2) + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

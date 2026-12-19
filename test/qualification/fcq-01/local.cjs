'use strict';

// Single-process, synthetic origin. Establish ordering by acknowledged events
// within one trial, never by subtracting timestamps from different guests.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { inspect, checkOverlap } = require('./trace.cjs');

async function trial(config, build, mode, id) {
  const { arm, budget } = build;
  const secret = randomBytes(16).toString('hex');
  const key = ['fcq01', randomBytes(8).toString('hex'), arm, budget, 'html', 'p' + id, mode, 'utf8'].join(':');
  const value = 'edition·' + key + '·✓';
  const events = [], requests = [], samples = [];
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]);
  const abortWait = () => { held.resolve(false); release.resolve(false); };
  signal.addEventListener('abort', abortWait, { once: true });
  let reads = 0, acknowledged = false, revoked = false, failed;
  const token = who => [secret, id, who].join('.');
  const expectedAck = mode === 'prompt' || mode === 'revoke';

  async function handle(req, res) {
    if (req.url === '/value') {
      if (++reads === 1) {
        events.push('held');
        held.resolve(true);
        if (mode === 'interrupt') {
          await sleep(budget + 100);
          return res.end(value);
        }
        if (mode === 'prompt') await sleep(40);
        if (mode === 'slow') await sleep(700);
        if (expectedAck || mode === 'slow') assert(await release.promise, 'no release');
        events.push('release');
      }
      return res.end(value);
    }
    const access = req.headers['x-access'] || '';
    const who = access.split('.')[2];
    if (!/^\d\d$/.test(who) || access !== token(who)) return res.writeHead(403).end();
    events.push(req.url.slice(1) + '-' + who);
    if (req.url === '/pending') {
      assert(expectedAck && who === '01' && reads === 1 && !acknowledged);
      acknowledged = true;
      revoked = mode === 'revoke';
      events.push(revoked ? 'revoked' : 'pending-ack');
      res.end('ok');
      release.resolve(true);
      return;
    }
    assert(['/current', '/verify'].includes(req.url));
    if (req.url === '/verify' && ((mode === 'cancel' && who === '00') || (revoked && who === '01'))) {
      return res.writeHead(403).end();
    }
    res.writeHead(200, { 'x-winner': key, 'x-cache-mode': 'enabled',
      'x-wait-policy': mode === 'slow' && +who > 0 && +who <= 5 ? 'optional' : 'required' }).end();
  }

  async function get(index, status, label, body) {
    const who = String(index).padStart(2, '0');
    const response = await fetch(config.baseUrl + '/page', { signal, redirect: 'error',
      headers: { 'x-access': token(who) } });
    const text = await response.text();
    const raw = response.headers.get('x-fcq-01');
    // Preserve measurements even when a timing or response gate rejects one.
    samples.push({ who, status: response.status, raw: /^[-,0-9]{1,1024}$/.test(raw) ? raw : null });
    assert.equal(response.status, status, mode + ' ' + who + ' status ' + response.status);
    assert.equal(response.headers.get('x-result'), label);
    assert(text === body, mode + ' ' + who + ' unexpected body');
    assert(!response.headers.has('x-b05') && !response.headers.has('x-b05-stages'));
    const trace = inspect(raw, { budget, status, label });
    requests.push({ who, status, label, trace });
    events.push('received-' + who);
    return trace;
  }

  config.handle = (req, res) => handle(req, res).catch(error => {
    failed = error;
    res.destroy();
    abort.abort();
  });
  try {
    if (mode === 'cancel' || mode === 'interrupt') {
      if (mode === 'cancel') await get(0, 403, null, 'denied');
      else await get(0, 504, null, 'Gateway Timeout');
      await get(12, 200, 'filled', value);
    } else {
      const owner = get(0, 200, 'filled', value);
      // Attach the observer immediately so a failed owner also stops the barrier.
      await Promise.race([held.promise, owner]);
      assert(reads === 1 && !signal.aborted, 'owner did not reach value');
      if (mode === 'slow') {
        const followers = await Promise.all(Array.from({ length: 11 }, (_, i) => i < 5
          ? get(i + 1, 200, 'timeout', 'omitted') : get(i + 1, 503, 'timeout', 'unavailable')));
        assert(followers.every(t => t.readiness === 0 && t.transfer === 1 && t.releaseStatus === 0));
        events.push('drops-ack');
        release.resolve(true);
      } else {
        const follower = await (mode === 'prompt' ? get(1, 200, 'hit', value) : get(1, 403, null, 'denied'));
        assert(acknowledged && follower.acknowledged === 1 && follower.readiness === 0);
        assert(follower.transfer === 2 && follower.phaseVerified >= 0);
      }
      await owner;
      checkOverlap(events, mode);
    }
    await get(13, 200, 'hit', value);
    assert.equal(reads, ['cancel', 'interrupt'].includes(mode) ? 2 : 1);
    if (failed) throw failed;
    return { build: build.id, wasm: build.wasm, mode, id, events, requests };
  } catch (error) {
    writeFileSync(config.failure, JSON.stringify({ scored: false, build: build.id, mode, id, events, samples }, null, 2));
    throw failed || error;
  } finally {
    abort.abort();
    config.handle = null;
  }
}

module.exports = async function local(req, dir, out, identity) {
  const cli = req('@pulse-compute/provider-fastly/testing/fastly-cli');
  const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct',
    viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const config = { failure: join(out, 'incomplete.json') };
  const origin = createServer((request, response) => {
    if (request.url === '/') return response.end('ready');
    if (!config.handle) return response.writeHead(409).end();
    config.handle(request, response);
  });
  const trials = [];
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const manifestFile = join(dir, 'fastly.toml');
    writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'fcq-01', backends: {
      origin: { url: 'http://127.0.0.1:' + origin.address().port + '/', useSni: false }
    } }));
    for (const build of identity.builds) {
      const wasmFile = join(out, build.id + '.wasm');
      assert.equal(hash(wasmFile), build.wasm);
      const service = await cli.startFastlyComputeServe({ launcher, manifestFile, packageRoot: dir, wasmFile });
      try {
        config.baseUrl = service.baseUrl;
        for (const mode of ['prompt', 'slow', 'revoke', 'cancel', 'interrupt']) {
          console.log(build.id, mode);
          trials.push(await trial(config, build, mode, String(9000 + trials.length)));
        }
      } finally { await service.stop(); }
    }
  } finally {
    origin.closeAllConnections();
    origin.close();
  }
  return { scored: false, viceroy: launcher.inspection.version, sha256: hash(launcher.inspection.binary), trials };
};

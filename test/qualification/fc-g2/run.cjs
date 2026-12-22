'use strict';

// Local synthetic traffic only. Each trial owns a new loopback origin and host.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { dirname, join, resolve, sep } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { verify } = require('../fc-g1/verify.cjs');
const { tools, evidence } = require('../fc-g1/pins.json');
const { CoordinationError, requireWitness, followers, schedule, checkTrial, review } = require('./review.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');
const nonce = () => randomBytes(12).toString('hex');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function withHost(bin, wasm, origin, run) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'fc-g2-'));
  let host;
  try {
    const port = await listen(origin);
    const reserve = createServer();
    const addr = '127.0.0.1:' + await listen(reserve);
    await new Promise(done => reserve.close(done));
    const config = join(dir, 'fastly.toml');
    fs.writeFileSync(config, 'manifest_version = 3\nname = "fc-g2"\n[local_server.backends.origin]\n' +
      'url = "http://127.0.0.1:' + port + '"\n');
    host = spawn(bin, ['--addr', addr, '--config', config, wasm], { cwd: dir, stdio: 'ignore' });
    await once(host, 'spawn');
    const base = 'http://' + addr;
    for (let i = 0; i < 100; i++) {
      assert.equal(host.exitCode, null, 'Viceroy stopped');
      try {
        const r = await fetch(base + '/ready', { signal: AbortSignal.timeout(2000) });
        await r.text();
        assert.equal(r.status, 404);
        break;
      } catch (error) {
        if (error.cause?.code !== 'ECONNREFUSED' || i === 99) throw error;
        await sleep(25);
      }
    }
    return await run(base);
  } finally {
    origin.closeAllConnections();
    origin.close();
    if (host?.pid && host.exitCode === null && host.signalCode === null) {
      const exit = once(host, 'exit');
      host.kill();
      await exit;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function numbers(header) {
  if (header === null) return null;
  assert(/^(?:-1|0|[1-9]\d*)(?:,(?:-1|0|[1-9]\d*))*$/.test(header), 'invalid trace');
  return header.split(',').map(Number);
}

async function trial(bin, wasm, record) {
  const { spec: { arm, cache, hold }, events, responses } = record;
  const pending = cache && arm === 'probe';
  const tag = randomBytes(2).toString('hex');
  const key = 'fcg2:' + nonce() + ':revoke:public:p' + tag + ':r1:v1:utf8';
  record.keySha256 = sha(key);
  const value = 'edition·' + key + '·✓';
  // The frozen probe recognizes .01 as its observation switch. The full
  // synthetic credential identifies each principal. Never key on the suffix.
  const token = flag => nonce() + '.' + tag + '.' + flag;
  const identities = new Map([['owner', token('00')], ['withdrawn', token('01')],
    ['sibling', token('01')], ['warm', token('13')]]);
  const roles = new Map([...identities].map(([role, id]) => [id, role]));
  assert.equal(roles.size, 4);
  const started = process.hrtime.bigint();
  const now = () => Number(process.hrtime.bigint() - started);
  const mark = name => events.push({ name, ns: now() });
  const held = Promise.withResolvers();
  const paired = Promise.withResolvers();
  const barrier = new Map();
  const controller = new AbortController();
  const { signal } = controller;
  const failure = Promise.withResolvers();
  const stop = error => { failure.resolve(error); controller.abort(); };
  let revoked = false, fresh = false;
  function answer(res, role, phase) {
    const denied = revoked && (role === 'withdrawn' || role === 'fresh');
    mark(role + ':' + (denied ? 'deny' : phase));
    if (denied) return res.writeHead(403).end();
    res.writeHead(200, { 'x-winner': key, 'x-cache-mode': cache ? 'enabled' : 'disabled' }).end();
  }
  function park(role, res) {
    requireWitness(followers.includes(role) && !barrier.has(role) && !revoked, 'unexpected barrier ' + role);
    barrier.set(role, res);
    if (barrier.size === 2) paired.resolve();
  }
  const origin = createServer((req, res) => {
    try {
      if (req.url === '/') return res.end('ready');
      assert.equal(req.method, 'GET');
      if (req.url === '/value') {
        mark('value');
        return res.end(value);
      }
      let role = roles.get(req.headers['x-access']);
      requireWitness(role, 'unknown principal');
      if (role === 'withdrawn' && fresh) role = 'fresh';
      if (req.url === '/current') {
        answer(res, role, 'admit');
        if (cache && !pending && followers.includes(role)) park(role, null);
      } else if (req.url === '/pending') {
        requireWitness(pending, 'unexpected pending marker');
        mark(role + ':pending');
        park(role, res);
      } else {
        assert.equal(req.url, '/verify');
        mark(role + ':verify');
        if (role === 'owner') held.resolve(res);
        else if (!cache && followers.includes(role)) park(role, res);
        else answer(res, role, 'allow');
      }
    } catch (error) {
      stop(error);
      res.destroy();
    }
  });

  await withHost(bin, wasm, origin, async base => {
    const requests = [];
    function get(role) {
      const access = identities.get(role === 'fresh' ? 'withdrawn' : role);
      const request = fetch(base + '/page', { signal, redirect: 'error', headers: { 'x-access': access } })
        .then(async r => {
          const text = await r.text();
          mark(role + ':response');
          const body = text === value ? 'exact' : ['denied', 'unavailable'].includes(text) ? text : 'unexpected';
          responses[role] = { status: r.status, result: r.headers.get('x-result'), body,
            validator: r.headers.has('etag') || r.headers.has('last-modified'),
            cacheControl: r.headers.get('cache-control'),
            wait: numbers(r.headers.get('x-b05')), stages: numbers(r.headers.get('x-b05-stages')) };
          assert(body !== 'unexpected' && (body !== 'exact' || !['withdrawn', 'fresh'].includes(role)),
            role + ' unexpected delivery');
        });
      requests.push(request);
      request.catch(stop);
      return request;
    }
    async function drive() {
      const owner = get('owner');
      const verification = await Promise.race([held.promise, owner]);
      requireWitness(verification, 'owner never held');
      const pair = followers.map(get);
      await Promise.race([paired.promise, ...pair]);
      requireWitness(barrier.size === 2 && !followers.some(r => responses[r]), 'incomplete follower barrier');
      revoked = true;
      mark('withdraw');
      const until = events.at(-1).ns + hold * 1e6;
      if (pending) for (const [role, res] of barrier) {
        mark(role + ':ack');
        res.end('ok');
      }
      for (let remaining = until - now(); remaining > 0; remaining = until - now()) {
        await sleep(Math.ceil(remaining / 1e6), null, { signal });
      }
      mark('release');
      answer(verification, 'owner', 'allow');
      if (!cache) for (const [role, res] of barrier) answer(res, role, 'allow');
      await Promise.all([owner, ...pair]);
      await get('warm');
      fresh = true;
      await get('fresh');
    }
    const timeout = setTimeout(() => stop(revoked ? Error('incomplete receipts after withdrawal') :
      new CoordinationError('barrier not reached')), 5000);
    try {
      await Promise.race([drive(), failure.promise.then(error => { throw error; })]);
      if (signal.aborted) throw await failure.promise;
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await Promise.allSettled(requests);
    }
  });
}

async function main() {
  assert.equal(process.argv.length, 4, 'Usage: node run.cjs EXTRACTED_G1 NEW_OUTPUT');
  const [input, output] = process.argv.slice(2).map(p => resolve(p));
  verify(input);
  const parent = fs.realpathSync(dirname(output));
  const frozen = fs.realpathSync(input);
  assert(parent !== frozen && !parent.startsWith(frozen + sep), 'keep results outside the G1 replay');
  const bin = fs.realpathSync(process.env.PULSE_VICEROY_BIN);
  const viceroy = sha(fs.readFileSync(bin));
  assert.equal(viceroy, tools.viceroySha256, 'unexpected Viceroy');
  assert.equal(execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim(), 'viceroy ' + tools.viceroy);
  fs.mkdirSync(output);
  const report = { schema: 'fastly-cache.fc-g2.v1', scored: false, input: evidence.indexSha256,
    node: process.version, viceroy, trials: [] };
  const save = name => fs.writeFileSync(join(output, name), JSON.stringify(report, null, 2) + '\n');
  try {
    for (const spec of schedule) {
      const { arm, budget } = spec;
      const wasm = join(input, 'guests', arm + '-' + budget + (arm === 'probe' ? '.ts.wasm' : '.wasm'));
      assert.equal(sha(fs.readFileSync(wasm)), spec.wasm);
      const record = { spec, events: [], responses: {} };
      report.trials.push(record);
      await trial(bin, wasm, record);
      const { hold, coordination, outcome } = checkTrial(record);
      console.log(arm, budget, hold, coordination, outcome);
    }
    review(report);
    save('local.json');
  } catch (error) {
    report.failure = { kind: error instanceof CoordinationError ? 'coordination' : 'regression-or-harness',
      reason: error.message };
    save('incomplete.json');
    throw error;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

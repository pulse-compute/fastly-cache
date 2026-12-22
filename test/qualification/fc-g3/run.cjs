'use strict';

const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const { join, resolve, dirname, sep } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { build, hash } = require('./build.cjs');
const pins = require('./pins.json');
const g1 = require('../fc-g1/pins.json');
const plan = require('./protocol.json');
const { stream, checkpoint } = require('./trace.cjs');
const { review, spec, protocolHash } = require('./review.cjs');
const now = () => process.hrtime.bigint();
const elapsed = start => Number(now() - start);
const nonce = () => randomBytes(10).toString('hex');
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

async function trial(state, record) {
  const { scenario, id, events, responses } = record;
  const { direct, follower, disconnect, target } = spec(scenario);
  const tag = randomBytes(2).toString('hex');
  const key = 'fcg3:' + nonce() + ':revoke:public:p' + tag + ':r1:v1:utf8';
  const value = 'edition·' + key + '·✓';
  record.key = createHash('sha256').update(key).digest('hex');
  const tokens = new Map();
  const started = now();
  const mark = name => events.push({ name, ns: elapsed(started) });
  const controller = new AbortController();
  const { signal } = controller;
  const stop = error => controller.abort(error);
  const timer = setTimeout(() => stop(Error('trial observation timeout')), plan.trialTimeoutMs);
  const gates = new Map(['owner', 'waiter', 'sibling'].map(role => [role, Promise.withResolvers()]));
  let released = false;
  function answer(res, role) {
    const denied = role === 'denied' || (role === 'owner' && ['cancel', 'failed-close'].includes(scenario))
      || (role === 'waiter' && disconnect);
    mark(role + (denied ? ':deny' : ':allow'));
    if (denied) return res.writeHead(403).end();
    res.writeHead(200, { 'x-winner': key, 'x-cache-mode': direct ? 'disabled' : 'enabled' }).end();
  }
  state.handle = (req, res) => {
    assert.equal(req.method, 'GET');
    if (req.url === '/value') {
      mark('value');
      return res.end(value);
    }
    const role = tokens.get(req.headers['x-access']);
    assert(role, 'foreign request');
    if (req.url === '/current') {
      mark(role + ':current');
      if (role === 'denied') return answer(res, role);
      return res.writeHead(200, { 'x-winner': key, 'x-cache-mode': direct ? 'disabled' : 'enabled' }).end();
    }
    assert(['/pending', '/verify'].includes(req.url));
    mark(role + req.url.replace('/', ':'));
    if (!released && (role === 'owner' || direct || req.url === '/pending')) {
      assert.equal(req.url, role === 'owner' || direct ? '/verify' : '/pending');
      return gates.get(role).resolve(res);
    }
    assert.equal(req.url, '/verify');
    answer(res, role);
  };

  const sockets = new Map();
  function start(role) {
    const fault = role === target ? ({
      'owner-trap': 'verify', 'direct-trap': 'verify', 'follower-trap': 'pending',
      'lost-publish-ack': 'lost', 'failed-close': 'close', 'failed-drop': 'drop'
    })[scenario] : null;
    const token = (fault || 'normal') + '-' + nonce() + '.' + tag +
      (['waiter', 'sibling'].includes(role) ? '.01' : '.00');
    tokens.set(token, role);
    const done = Promise.withResolvers();
    const request = http.get(state.url + '/page?case=' + id + '-' + role,
      { headers: { 'x-access': token }, agent: false, signal }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', stop);
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString();
          const kind = body === value ? 'exact' : ['denied', 'failed', 'unavailable'].includes(body) ? body :
            res.statusCode === 500 && !body.includes(key) ? 'engine-error' : 'unexpected';
          const trace = field => res.headers[field]?.split(',').map(Number) ?? null;
          responses[role] = { status: res.statusCode, body: kind, result: res.headers['x-result'] ?? null,
            wait: trace('x-b05'), phases: trace('x-b05-stages'),
            validator: !!(res.headers.etag || res.headers['last-modified']) };
          mark(role + ':response');
          if (kind === 'unexpected' || (role === 'denied' && kind === 'exact')) stop(Error('unexpected delivery'));
          done.resolve();
        });
      });
    let closing = false;
    request.on('error', err => { if (!closing && !signal.aborted) stop(err); });
    sockets.set(role, async () => {
      const socket = request.socket;
      assert(socket && !socket.destroyed && !responses[role], 'socket was not live');
      closing = true;
      const closed = once(socket, 'close');
      socket.destroy();
      await closed;
      assert(!responses[role]);
      mark(role + ':disconnect');
      responses[role] = { disconnected: true };
      done.resolve();
    });
    return done.promise;
  }
  const gate = (role, request) => Promise.race([gates.get(role).promise, request.then(() => {
    throw Error('lost coordination at ' + role);
  })]);
  async function drive() {
    const owner = start('owner');
    const verification = await gate('owner', owner);
    let waiter, pending;
    if (follower) {
      waiter = start('waiter');
      pending = await gate('waiter', waiter);
      if (scenario === 'failed-drop') {
        pending.end('ok');
        mark('waiter:ack');
        await waiter;
      }
    }
    const sibling = start('sibling');
    const other = await gate('sibling', sibling);
    if (disconnect) {
      await sockets.get(target)();
      const closed = now();
      while (elapsed(closed) < plan.disconnectSettleMs * 1e6) {
        await sleep(Math.ceil(plan.disconnectSettleMs - elapsed(closed) / 1e6), null, { signal });
      }
    }
    if (pending && scenario !== 'failed-drop') {
      mark('waiter:ack');
      pending.end('ok');
      if (scenario === 'follower-trap') await waiter;
    }
    released = true;
    mark('release');
    if (direct) answer(other, 'sibling');
    else other.end('ok');
    answer(verification, 'owner');
    await Promise.all([owner, waiter, sibling]);
    await start('check');
    await start('warm');
    await start('denied');
    mark('observe');
    const since = now();
    while (elapsed(since) < plan.observationMs * 1e6) {
      await sleep(Math.max(1, Math.ceil(plan.observationMs - elapsed(since) / 1e6)), null, { signal });
    }
    mark('end');
    state.check();
    record.outstanding = checkpoint(state);
  }
  try {
    await Promise.race([drive(), once(signal, 'abort').then(() => { throw signal.reason; })]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    state.handle = null;
  }
}

async function runHost(cli, launcher, dir, wasmFile, cases, report) {
  const state = { origin: 0, rows: {}, engine: [], check() { if (this.error) throw this.error; } };
  const origin = http.createServer((req, res) => {
    if (req.url === '/') return res.end('ready');
    state.origin++;
    res.once('close', () => state.origin--);
    try { state.handle(req, res); }
    catch (error) { state.error = error; res.destroy(); }
  });
  let service;
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const manifestFile = join(dir, 'fastly.toml');
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'fc-g3', backends: {
      origin: { url: 'http://127.0.0.1:' + origin.address().port + '/', useSni: false }
    } }));
    service = await cli.startFastlyComputeServe({ launcher, packageRoot: dir, manifestFile, wasmFile,
      env: { RUST_LOG: 'viceroy_lib=trace,viceroy=trace', NO_COLOR: '1' } });
    state.url = service.baseUrl;
    stream(service.child, state);
    for (let burst = 1; burst <= plan.bursts; burst++) for (const scenario of cases) {
      const id = 't' + report.trials.length;
      const row = { id, scenario, burst, wasm: hash(wasmFile), events: [], responses: {}, abi: {} };
      report.trials.push(row);
      console.log(id, scenario, burst);
      try { await trial(state, row); }
      finally {
        for (const [name, trace] of Object.entries(state.rows)) {
          if (name.startsWith(id + '-')) row.abi[name.slice(id.length + 1)] = trace;
        }
        row.engine = state.engine.splice(0);
        assert.equal(service.child.exitCode, null, 'engine stopped');
        state.check();
      }
    }
  } finally {
    origin.closeAllConnections();
    origin.close();
    if (service) await service.stop();
  }
}

async function main() {
  assert.equal(process.argv.length, 4, 'Usage: node run.cjs EXTRACTED_G1 NEW_OUTPUT');
  const [input, output] = process.argv.slice(2).map(p => resolve(p));
  const parent = fs.realpathSync(dirname(output));
  const root = fs.realpathSync(input);
  assert(parent !== root && !parent.startsWith(root + sep));
  assert.equal(hash(join(__dirname, 'protocol.json')), protocolHash);
  const binary = fs.realpathSync(process.env.PULSE_VICEROY_BIN);
  assert.equal(hash(binary), g1.tools.viceroySha256);
  fs.mkdirSync(output);
  const dir = fs.mkdtempSync(join(tmpdir(), 'fc-g3-'));
  const report = { protocol: protocolHash, input: g1.evidence.indexSha256, viceroy: hash(binary),
    scored: false, disposal: 'unknown', trials: [] };
  try {
    const { cli, builds } = build(input, dir, output);
    assert.deepEqual(builds, pins);
    const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct', viceroyBinary: binary, required: true });
    for (const { budget, probe, diagnostic } of builds) {
      for (const variant of ['probe', 'diagnostic']) {
        const file = variant === 'probe' ? join(input, 'guests', 'probe-' + budget + '.ts.wasm') :
          join(output, 'interruption-' + budget + '.wasm');
        assert.equal(hash(file), variant === 'probe' ? probe : diagnostic);
        await runHost(cli, launcher, dir, file, plan.scenarios.filter(s => spec(s).variant === variant), report);
      }
    }
    write(join(output, 'local.json'), report);
    const verdict = review(report);
    write(join(output, 'review.json'), verdict);
    console.log(verdict.status, verdict.reasons);
    if (verdict.status === 'hold') process.exitCode = 2;
  } catch (error) {
    report.failure = error.message;
    write(join(output, 'incomplete.json'), report);
    throw error;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { runHost };

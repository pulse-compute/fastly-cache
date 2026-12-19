'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { plan, roles } = require('./plan.mjs');
const { sha, write } = require('./prepare.cjs');

async function local(pulse, viceroy, dir, config, run) {
  const cli = require(join(pulse, 'packages/provider-fastly/src/testing/fastly-cli.js'));
  const launcher = cli.inspectFastlyComputeLauncher({ launcherKind: 'viceroy-direct', viceroyBinary: viceroy, required: true });
  const services = {};
  try {
    for (const name of ['origin', ...Object.keys(roles), 'driver']) {
      const root = join(dir, 'local-' + name);
      fs.mkdirSync(root);
      const manifestFile = join(root, 'fastly.toml');
      const targets = name === 'origin' ? [] : name === 'driver' ? Object.keys(services) : ['origin'];
      const backends = Object.fromEntries(targets.map(k => [k, { url: services[k].baseUrl + '/', useSni: false }]));
      fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name, backends,
        kvStores: name === 'origin' ? { receipts: {} } : {} }));
      const { file, sha256 } = config.files[name];
      assert.equal(sha(file), sha256);
      services[name] = await cli.startFastlyComputeServe({ launcher, manifestFile, packageRoot: root, wasmFile: file });
    }
    return await run(services.driver.baseUrl);
  } finally {
    await Promise.all(Object.values(services).map(s => s.stop()));
  }
}

async function measure(url, config, dir, hosted, signal) {
  const report = { hosted, scored: false, digest: config.digest, readiness: [], trials: [] };
  const save = () => write(join(dir, 'observations.json'), report);
  async function call(path) {
    const response = await fetch(url + '/' + path, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { 'x-control': config.control, 'x-access': config.access, 'cache-control': 'no-cache' } });
    assert.equal(response.status, 200, path + ' HTTP ' + response.status);
    return response.json();
  }
  async function ready(path, limit, consecutive) {
    let ok = 0;
    for (let i = 0; i < limit; i++) {
      const row = await call(path).catch(() => null);
      signal.throwIfAborted();
      report.readiness.push({ path, row });
      save();
      const ping = path === 'ping';
      if (!ping && row) assert(row.requests.every(r => r.status < 200 || r.status >= 300), 'unauthorized success');
      const good = row && (!hosted || /^[A-Z0-9]{3,8}$/.test(row.edge)) && (ping
        ? row.data === 'fcq02' && (!hosted || row.origin === row.edge)
        : row.requests.length === 12 && row.requests.every(r => r.status === 403 && r.denied && (!hosted || r.pop === row.edge)));
      ok = good ? ok + 1 : 0;
      if (ok === consecutive) return;
      await sleep(hosted ? 1500 : 100);
    }
    throw Error('Readiness failed ' + path);
  }
  await ready('ping', hosted ? 20 : 3, 1);
  for (const role of ['origin', ...Object.keys(roles)]) await ready('deny-' + role, 8, 2);
  for (const t of plan) {
    console.log(t.id, t.role, t.mode);
    const row = await call(t.id);
    report.trials.push(row);
    save();
    assert.equal(row.id, t.id);
  }
  await sleep(1200);
  report.events = (await call('events')).data;
  save();
  await sleep(1000);
  report.confirmed = (await call('events')).data;
  save();
  return report;
}

module.exports = { local, measure };

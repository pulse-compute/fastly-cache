// Use a separate local server per scenario. No observation of the private
// claim is inferred from a response. Count real origin requests instead.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dir = resolve(process.argv[2]);
const cli = createRequire(import.meta.url)(join(dir,'node_modules/@pulse-compute/provider-fastly/src/testing/fastly-cli.js'));
const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN ?? process.env.VICEROY_BIN, required:true});
for (const mode of ['late-fill','owner-loss','handoff']) {
  const packageRoot = mkdtempSync(join(tmpdir(),'required-read-'));
  const entered = Promise.withResolvers();
  let service, gate, attempts = 0;
  const origin = createServer((req, res) => {
    if (req.url === '/' && !req.headers.authorization) { res.writeHead(404).end(); return; }
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/test-result/r1.txt');
    assert.match(req.headers.authorization ?? '', /^AWS4-HMAC-SHA256 /);
    if (++attempts === 1) { gate = res; entered.resolve(); }
    else res.end('Featured');
  });
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const manifestFile = join(packageRoot, 'fastly.toml');
    writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'required-read',
      backends:{objects:{url:'http://127.0.0.1:' + origin.address().port, useSni:false}},
      configStores:{pulse_config:{published:'r1',capacity:'open'}},
      secretStores:{pulse_secrets:{access:'fixture',secret:'fixture'}}}));
    service = await cli.startFastlyComputeServe({launcher,packageRoot,manifestFile,wasmFile:join(dir,'out/bin/main.wasm')});
    async function get() {
      const r = await fetch(service.baseUrl + '/fill', {signal:AbortSignal.timeout(4500)});
      return [r.status, await r.text()];
    }
    const ok = [200,'Featured'], first = get();
    assert.equal(await Promise.race([entered.promise, first]), undefined, 'Owner completed before origin');
    const follower = get();
    if (mode === 'late-fill') {
      const second = get();
      assert.deepEqual(await Promise.all([follower,second]), [ok,ok]);
      assert.equal(gate.writableEnded, false);
      assert.equal(attempts, 3);
      gate.end('Featured');
      assert.deepEqual(await first, ok);
    } else {
      await sleep(20);
      gate.end(mode === 'owner-loss' ? 'Rejected' : 'Featured');
      assert.deepEqual(await first, mode === 'owner-loss' ? [503,'Unavailable'] : ok);
      assert.deepEqual(await follower, ok);
      assert.equal(attempts, mode === 'owner-loss' ? 2 : 1);
    }
    const before = attempts;
    assert.deepEqual(await get(), ok);
    assert.equal(attempts, before);
    console.log(JSON.stringify({mode, requests:mode === 'late-fill' ? 4 : 3, attempts, warmGets:0}));
  } finally {
    if (gate && !gate.writableEnded) gate.destroy();
    if (service) await service.stop();
    origin.closeAllConnections();
    origin.close();
    rmSync(packageRoot,{recursive:true,force:true});
  }
}

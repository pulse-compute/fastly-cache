import { schedule } from './protected.mjs';
// Allowlist data from the two private controllers. Never copy a journal, service address or guard.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { hash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { importsByModule } from '../fc-abi-00/inventory.mjs';
import baseline from '../fc-abi-00/baseline.json' with { type:'json' };

const root = process.argv[2];
const file = (...parts) => readFileSync(join(root,...parts));
const read = (...parts) => JSON.parse(file(...parts));
const digest = (...parts) => hash('sha256',file(...parts));
const save = (name, value) => writeFileSync(new URL(name,import.meta.url),
  gzipSync(JSON.stringify(value),{level:9}));
const installed = {};
for (const lane of ['ordinary','metadata','refresh','rollback']) {
  const r = read(lane,'receipt.json');
  assert.equal(r.packManifest,baseline.pins.pulsePackManifest);
  assert.equal(r.status,'passed');
  const pkg = r.packages.find(p=>p.name==='@pulse-compute/fastly-cache');
  assert.equal(digest(lane,pkg.tarball),pkg.sha256);
  const controls = {};
  for (const suite of ['boundary','transactions','refresh','metadata']) if (r[suite]) {
    const report = r[suite];
    assert.equal(digest(lane,suite+'.json'),report.report);
    controls[suite] = { count:report.cases ?? report.scenarios, report:report.report,
      status:report.status ?? report.recovery ?? report.local.status };
  }
  const builds = {};
  for (const {example,pin,wasm,bytes} of r.builds.filter(b=>b.pin)) {
    const data = file(lane,example,'main.wasm');
    assert.equal(hash('sha256',data),wasm);
    assert.equal(data.length,bytes);
    const imports = importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(data)));
    builds[example] = {pin,wasm,bytes,imports};
  }
  installed[lane] = {tarball:pkg.sha256,controls,builds,
    rejections:Object.fromEntries(r.rejections.map(r=>[r.example,r.code]))};
}
const run = read('run','resources.json');
const readers = read('run','readers.json');
assert.deepEqual(Object.keys(run.services).sort(),['driver','iad','inspect','plain','probe','renew']);
for (const [role,v] of Object.entries(run.services)) {
  assert(v.verified && v.deleted && v.absent);
  if (role === 'iad') continue;
  const wasm = file('run',role+'.wasm');
  assert.equal(hash('sha256',wasm),v.wasm);
  if (readers[role]) assert.deepEqual(readers[role], {grant:readers[role].grant, bytes:wasm.length,
    sha256:v.wasm, imports:importsByModule(WebAssembly.Module.imports(new WebAssembly.Module(wasm))).fastly_cache});
}
const samples = Object.fromEntries(readdirSync(join(root,'run/samples')).sort().map(name=>
  [name.split('.')[0],read('run/samples',name)]));
save('cost.json.gz',{readers,installed,samples,restored:run.services.renew.restored,
  pins:run.pins,retired:Object.keys(run.services).sort()});

for (const [lane,source,target] of [['proof','FC-RC2-05','initial'],['audited','grouped','protected']]) {
  const proof = {};
  for (const name of ['identity','helpers','before','after','preflight','conditioning','readiness',
                      'attempts','measurements','snapshots','report','teardown','metrics']) {
    proof[name] = read(lane,name+'.json');
  }
  assert.equal(digest('reader','out/bin/main.wasm'),proof.identity.appPins['4000']);
  assert.equal(digest('reader','probe-4000.ts.wasm'),proof.identity.probePins['4000'].sha256);
  const computed = spawnSync(process.execPath,[join(root,source,'runner/metrics.cjs'),join(root,lane)]);
  assert.equal(computed.status,lane==='proof'?1:0);
  assert.deepEqual(JSON.parse(computed.stdout),proof.metrics);
  if (lane==='audited') proof.pauses=read(lane,'pauses.json');
  proof.plan = schedule(join(root,source));
  save(target+'.json.gz',proof);
}

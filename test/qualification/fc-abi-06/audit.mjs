// Replay the untouched RC.2 oracle in a fresh directory. The first grouped driver
// emitted two extra pause fields. Preserve both measurements outside the fixed
// response schema, and verify them against the independently retained delay.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { schedule } from './protected.mjs';

const root = resolve(process.argv[2]);
const source = join(root,'final'), out = join(root,'audited');
const archive = join(root,'grouped'), metrics = join(archive,'runner/metrics.cjs');
const require = createRequire(metrics);
const review = './pulse/wasm/test/qualification/cache/review/';
const read = name => JSON.parse(readFileSync(join(source,name+'.json')));
const write = (name,value) => writeFileSync(join(out,name+'.json'),JSON.stringify(value));
const measurements = read('measurements');
const {rows,events,delay}=measurements;
assert.deepEqual(rows,read('attempts'));
const pauses = existsSync(join(source,'pauses.json')) ? read('pauses') : {};
for (const [n,[id,,,mode]] of schedule(archive).entries()) {
  assert.equal(id,rows[n].id);
  if (mode!=='stale-link') continue;
  if (Object.hasOwn(rows[n],'pause')) {
    assert(!Object.hasOwn(pauses,id));
    pauses[id]=rows[n].pause;
    delete rows[n].pause;
  }
  assert(Number.isSafeInteger(pauses[id]) && pauses[id]>=2000);
}
assert.equal(Object.keys(pauses).length,2);
assert.equal(Math.min(...Object.values(pauses)),delay['4000']);
require(review+'hosted.cjs').verify(read);
const report=require(review+'audit.cjs').audit(rows,events,false,delay);
if (existsSync(join(source,'report.json'))) assert.deepEqual(report,read('report'));
mkdirSync(out,{mode:0o700});
for (const name of ['identity','helpers','before','after','preflight','conditioning','readiness','snapshots','teardown'])
  write(name,read(name));
write('pauses',pauses);
write('attempts',rows);
write('measurements',measurements);
write('report',report);
console.log(report);
write('metrics',JSON.parse(execFileSync(process.execPath,[metrics,out])));

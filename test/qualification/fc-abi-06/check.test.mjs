import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load, verify, verifyBuilds, verifyCost } from './verify.mjs';
import { checkArm } from './score.mjs';
import { protectedResult } from './protected.mjs';

const cost=load('cost');
const file=name=>fileURLToPath(new URL(name,import.meta.url));
test('recompute the complete paired report from both POPs',()=>{
  const runs=verifyCost(cost);
  assert.equal(Object.keys(runs).length,2);
  for (const {short,long,service} of Object.values(runs)) {
    assert.equal(service.windows.length,3);
    assert.equal(service.stats.mixed,0);
    for (const {stats,cohorts} of [short,long]) {
      assert.equal(stats.mixed,0);
      assert.equal(cohorts.stale.written.renew,0);
      assert.equal(cohorts.stale.written.plain,cohorts.stale.n*8);
      assert.equal(cohorts.stale.updates.renew,cohorts.stale.n);
    }
  }
  assert.deepEqual(execFileSync(process.execPath,[file('report.mjs')]),readFileSync(file('measurements.md')));
});

test('restore the old binary, grants and behavior, and reject cross-profile grants',()=>{
  const result=verifyBuilds(cost);
  assert.equal(result.grants.unchanged.length,8);
  assert.equal(result.implemented.length,15);
  assert(result.grants.rejections.includes('refresh-inspect-grant'));
  for (const alter of [
    c=>c.readers.inspect.grant=c.readers.plain.grant,
    c=>c.installed.rollback.builds.optional.wasm=c.restored,
    c=>c.readers.renew.imports.push('transaction_update'),
    c=>c.retired.pop()
  ]) {
    const c=structuredClone(cost);
    alter(c);
    assert.throws(()=>verifyBuilds(c));
  }
});

test('reject stale delivery, lost proof, double settlement, missing getters and cleanup drift',()=>{
  const arm=cost.samples['driver-long-000'].rows.flatMap(r=>r[5]).find(a=>a[1][1]==='refreshed');
  assert(checkArm(arm,2));
  for (const [phase,field,value] of [
    [1,7,8],[1,9,2],[1,12,0],[1,13,0],[2,9,1],[2,11,1],[3,2,7],[4,13,1],
    [6,10,0],[8,9,1],[10,6,4]
  ]) {
    const bad=structuredClone(arm);
    bad[phase][field]=value;
    assert.throws(()=>checkArm(bad,2));
  }
});

test('replay both protected runs and require successful hosted evidence for each import',()=>{
  const p=load('protected');
  const result=verify(cost,p,load('initial'));
  assert.equal(Object.keys(result.hosted).length,15);
  assert.equal(result.matrix.counts.closedBusy,44);
  assert.equal(result.matrix.counts.revoked,8);
  assert.deepEqual(result.initial.intervals,{'8081':16102,'8083':31074,'8084':32059,'8086':34603});
  for (const alter of [
    r=>r.readiness.iad.live.at(-1).row[0].status=504,
    r=>r.teardown.empty=false,
    r=>r.snapshots[1].count++,
    r=>r.metrics.totals.cleanupErrors++,
    r=>{
      const index=r.plan.findIndex(t=>t[3]==='revoked-hit');
      for (const rows of [r.attempts,r.measurements.rows]) rows[index].answer='match';
    }
  ]) {
    const bad=structuredClone(p);
    alter(bad);
    assert.throws(()=>protectedResult(bad,bad.plan));
  }
});

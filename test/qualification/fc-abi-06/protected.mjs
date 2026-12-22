import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The archived runner owns the original oracle and full receipt correlation.
// Derive policy expectations without consulting this run's responses.
export function schedule(archive) {
  const require = createRequire(resolve(archive,'runner/metrics.cjs'));
  const path = './pulse/wasm/test/qualification/cache/review/';
  const {plan} = require(path+'plan.mjs');
  const {contract} = require(path+'audit.cjs');
  return plan.map(t=>[t.id,t.site,t.kind,t.mode,t.variant?contract(t):null]);
}

function checkRun(p,plan) {
  assert.equal(plan.length,92);
  assert.equal(p.identity.digest,'d11b74a75e1d137972f1097484b40ae3117953f1fadf6cf0269365a25867899d');
  assert.deepEqual(p.before,p.after);
  assert.equal(p.before.simple.wasmSha256,p.identity.appPins['4000']);
  assert.equal(p.before.live.wasmSha256,p.identity.probePins['4000'].sha256);
  assert.deepEqual(p.snapshots[0],p.snapshots[1]);
  assert.deepEqual(p.teardown,{deleted:true,services:6,empty:true,storeStatus:404});
  assert.deepEqual(p.measurements.rows,p.attempts);
  assert.equal(p.attempts.length,plan.length);
  assert.equal(p.snapshots[0].count,plan.length + Object.values(p.measurements.events).flat().length);
  const readiness={};
  for (const [site,pop] of Object.entries(p.report.sites)) {
    for (const [stage,n] of [['conditioning',6],['readiness',2]]) {
      const rows = [];
      let missingWaves=0;
      for (const role of ['simple','live']) {
        const waves=p[stage][site][role];
        assert(waves.length>=n);
        for (const batch of waves.slice(-n)) {
          if (stage==='readiness') {
            assert.equal(batch.edge,pop);
            assert.equal(batch.row.length,12);
            assert(batch.row.every(r=>r.status===403 && r.denied));
          }
        }
        missingWaves+=waves.filter(r=>!r).length;
        rows.push(...waves.flatMap(b=>b?.row??[]));
      }
      readiness[site+'-'+stage]={responses:rows.length,missingWaves,expired:rows.filter(r=>r.status===504).length};
    }
  }
  assert.equal(new Set(Object.values(p.report.sites)).size,2);
  return readiness;
}

export function protectedResult(p,plan) {
  const readiness=checkRun(p,plan);
  assert.deepEqual(Object.keys(p.pauses).sort(),plan.filter(t=>t[3]==='stale-link').map(t=>t[0]).sort());
  const waits=Object.values(p.pauses);
  assert(waits.every(n=>Number.isSafeInteger(n) && n>=2000));
  assert.equal(Math.min(...waits),p.measurements.delay['4000']);
  const counts={promptHits:0,closedBusy:0,omissions:0,required503:0,cancelled:0,interrupted:0,revoked:0,policy:0};
  for (const [n,[id,site,kind,mode,policy]] of plan.entries()) {
    const row = p.attempts[n];
    assert.equal(row.id,id);
    assert.equal(row.edge,p.report.sites[site]);
    const events=p.measurements.events[id];
    const reads=events.filter(e=>e.op==='value').length;
    if (policy) {
      assert.equal(row.pop,row.edge);
      for (const k of ['status','answer','label']) assert.equal(row[k],policy[k],id+' '+k);
      assert.equal(reads,policy.reads);
      assert.equal(events.filter(e=>e.op==='verify').length,policy.verify);
      if (policy.status===200) assert(row.private);
      counts.policy++;
      continue;
    }
    assert.equal(row.kind,kind);
    assert.equal(row.mode,mode);
    const [owner,...followers]=row.cold;
    for (const r of [...row.cold,...row.recovery,...row.warm]) assert.equal(r.pop,row.edge);
    const hit=r=>r.status===200 && r.label==='hit' && r.answer==='match';
    assert(row.warm.every(hit));
    if (mode==='cancel'||mode==='interrupt') {
      const cancel=mode==='cancel';
      assert.equal(owner.status,cancel?403:504);
      assert.equal(row.recovery[0].label,'filled');
      counts[cancel?'cancelled':'interrupted']++;
      continue;
    }
    assert.equal(owner.label,'filled');
    assert.equal(reads,1);
    if (mode==='4028') {
      assert.equal(followers[0].status,403);
      assert.equal(followers[0].answer,'denied');
      assert(hit(followers[1]));
      counts.revoked++;
    } else if (mode==='prompt') {
      assert(followers.every(hit));
      counts.promptHits+=followers.length;
    } else {
      assert.equal(mode,'slow');
      for (const r of followers) {
        assert.equal(r.label,'timeout');
        assert.equal(r.status,r.index<=5?200:503);
        assert.equal(r.answer,r.index<=5?'omitted':'unavailable');
        counts[r.index<=5?'omissions':'required503']++;
        if (kind==='probe') {
          assert.equal(r.trace[7],1);
          counts.closedBusy++;
        }
      }
    }
  }
  assert.equal(p.metrics.totals.cleanupErrors,0);
  assert.equal(p.metrics.totals.lateTransfers,0);
  assert.equal(p.report.status,'passed');
  assert.deepEqual(p.report.failures,[]);
  assert.equal(p.report.responses,516);
  return {readiness,pauses:p.pauses,counts,groups:p.report.groups,receipts:p.snapshots[0].count};
}

// Preserve the blocked run independently. Receipts bound the interval from
// the previous fill verification to the next admission, not object residency.
export function history(initial,final) {
  const readiness=checkRun(initial,initial.plan);
  assert.equal(initial.report.status,'blocked');
  assert.deepEqual(initial.identity,final.identity);
  const bySite=(p,site)=>p.plan.filter(t=>t[1]===site).map(t=>t.slice(1));
  for (const site of ['iad','lhr']) {
    assert.deepEqual(bySite(initial,site),bySite(final,site));
    assert.equal(bySite(final,site).length,46);
  }
  const failures=initial.report.failures;
  assert.deepEqual(failures.map(f=>f.id),['7344','8081','8083','8084','8086']);
  const {rows,events}=initial.measurements;
  assert.deepEqual(failures[0].issues,['unconfirmed-owner-barrier']);
  assert(!events['7344'].some(e=>e.op==='barrier'));
  const intervals={};
  for (const {id,issues} of failures.slice(1)) {
    const index=rows.findIndex(r=>r.id===id);
    const r=rows[index];
    assert.deepEqual(issues,['response','receipts']);
    assert.deepEqual([r.status,r.answer,r.label,r.private],[200,'match','filled',true]);
    const [,site,,mode]=initial.plan[index];
    const previous=initial.plan.slice(0,index).findLast(([,s,,m],i)=>
      site===s && rows[i].label==='filled' && (mode==='rollback'?m==='seed-old':['advance','recheck-new'].includes(m)));
    intervals[id]=events[id].find(e=>e.op==='current').at-events[previous[0]].find(e=>e.op==='verify').at;
  }
  return {readiness,failures,intervals};
}

// Optional full audit using the unmodified pinned FC-RC2-05 runner.
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const require = createRequire(resolve(process.argv[2],'runner/metrics.cjs'));
  const path = './pulse/wasm/test/qualification/cache/review/';
  const initial = process.argv[3]==='initial';
  const name = initial?'initial':'protected';
  const p = JSON.parse(gunzipSync(readFileSync(new URL(name+'.json.gz',import.meta.url))));
  assert.deepEqual(p.plan,schedule(process.argv[2]));
  require(path+'hosted.cjs').verify(name=>p[name]);
  const {rows,events,delay}=p.measurements;
  assert.deepEqual(require(path+'audit.cjs').audit(rows,events,false,delay),p.report);
  console.log(initial?p.report.failures:protectedResult(p,p.plan));
}

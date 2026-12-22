import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import baseline from '../fc-abi-00/baseline.json' with { type:'json' };
import { coverage } from '../fc-abi-00/inventory.mjs';
import { calls, getters, summarize } from '../fc-abi-01/matrix.mjs';
import probe from '../fc-abi-01/evidence.json' with { type:'json' };
import counts from '../fc-abi-03/evidence.json' with { type:'json' };
import { score as counters } from '../fc-abi-03/score.mjs';
import renewal from '../fc-abi-05/evidence.json' with { type:'json' };
import { checkReader, checkTrials } from '../fc-abi-05/check.mjs';
import lookup from '../../lookup-grants.json' with { type:'json' };
import refresh from '../../refresh-grants.json' with { type:'json' };
import { protectedResult, history } from './protected.mjs';
import { score } from './score.mjs';

export const load = name=>JSON.parse(gunzipSync(readFileSync(new URL(name+'.json.gz',import.meta.url))));
const profiles = {...lookup,...refresh};
const trio = ['plain','inspect','renew'];

export function verifyBuilds({readers,installed,pins,restored,retired}) {
  const original=coverage(baseline);
  const unchanged=[],added=[];
  for (const [profile,entries] of Object.entries(profiles)) {
    for (const [operations,grant] of Object.entries(entries)) {
      const old=baseline.grants[profile]?.[operations];
      if (old) assert.equal(grant,old);
      (old?unchanged:added).push(profile+'/'+operations);
    }
  }
  assert.equal(unchanged.length,8);
  assert.equal(new Set(Object.values(profiles).flatMap(Object.values)).size,unchanged.length+added.length);
  assert.equal(new Set(Object.values(installed).map(r=>r.tarball)).size,1);
  assert.deepEqual(Object.keys(installed).sort(),['metadata','ordinary','refresh','rollback']);
  const rejections=[];
  for (const [lane,{controls,builds,rejections:errors}] of Object.entries(installed)) {
    for (const check of Object.values(controls)) assert.equal(check.status,'passed');
    if (lane==='metadata'||lane==='refresh') assert.equal(controls[lane].count,lane==='metadata'?58:54);
    else {
      assert.equal(controls.boundary.count,70);
      assert.equal(controls.transactions.count,12);
      assert.deepEqual(Object.keys(builds).sort(),['cancel','optional','required']);
      for (const [id,b] of Object.entries(builds)) {
        const ref=baseline.builds[id];
        assert.deepEqual([b.pin,b.wasm,b.bytes,b.imports],
          [ref.grant,ref.sha256,ref.bytes,baseline.importSets[ref.importSet]]);
      }
    }
    if (lane!=='rollback') for (const [name,code] of Object.entries(errors)) {
      if (code==='PULSE_HOST_EXTENSION_BINDING') rejections.push(name);
    }
  }
  assert.equal(rejections.length,13);
  assert.deepEqual(installed.rollback.builds,installed.ordinary.builds);
  assert.equal(restored,baseline.builds.required.sha256);
  assert.equal(installed.refresh.builds.lookupRequiredForRefresh.wasm,renewal.hosted.deployed[0]);
  assert.deepEqual(retired,['driver','iad','inspect','plain','probe','renew']);
  const base=Object.keys(original.exercised);
  for (const [i,role] of trio.entries()) {
    const r=readers[role];
    const name=['lookupRequired','inspectRequired','lookupRequiredForRefresh'][i];
    assert.equal(r.grant,profiles[name]['lookup+fillWithMetadata+cancel'+(i===2?'+refresh':'')]);
    assert.equal(r.sha256,pins[role+'.wasm']);
    assert.deepEqual(r.imports,[...base,...[[],getters,calls][i]].sort());
  }
  const implemented=[...new Set(trio.flatMap(r=>readers[r].imports))].sort();
  assert.deepEqual([...implemented,...original.excluded,...original.deferred].sort(),baseline.abi);
  return {implemented,adjusted:original.adjusted,full:original.full,deferred:original.deferred,
    grants:{unchanged,added,rejections},readers,restored};
}

export function verifyCost(c) {
  const results={};
  for (const route of ['driver','iad']) {
    const service=score(c.samples,route,'comparison');
    const {pop}=service.stats;
    assert(!results[pop]);
    const rollback=Object.entries(c.samples).filter(([k])=>k.startsWith(route+'-rollback-'));
    assert(rollback.length>=2);
    for (const [,wave] of rollback.slice(-2)) {
      assert.equal(wave.pop,pop);
      assert.deepEqual(wave.rows.map(([role,path,site,status,,value])=>[role,path,site,status,value]),
        [...trio,'probe'].map(role=>[role,'ready',pop,200,role==='renew'?'Featured':'ready']));
    }
    const short=score(c.samples,route,'short'),long=score(c.samples,route,'long');
    for (const r of [service,short,long]) {
      assert.equal(r.stats.pop,pop);
      assert.equal(r.stats.errors+r.stats.timeouts+r.stats.lost,0);
    }
    results[pop]={service,short,long,rollbackWaves:rollback.length};
  }
  return results;
}

export function verify(c,p,prior) {
  const initial=history(prior,p);
  const inventory=verifyBuilds(c);
  const cost=verifyCost(c);
  const matrix=protectedResult(p,p.plan);
  assert.deepEqual(summarize(probe.local,probe.hosted),probe.summary);
  assert.deepEqual(counters(counts.hosted.samples),counts.hosted.summary);
  checkReader(renewal.hosted.reader);
  assert.deepEqual(checkTrials(renewal.hosted.trials),renewal.hosted.summary);
  const hosted={};
  const credit=(names,path,n)=>{
    assert(n>0);
    for (const name of names) {
      assert(!hosted[name]);
      hosted[name]={path,n};
    }
  };
  credit(['transaction_lookup_async','cache_busy_handle_wait','get_state','get_length','get_body','close'],
    'protected prompt follower hits',matrix.counts.promptHits);
  credit(['transaction_insert'],'protected refill after interruption',matrix.counts.interrupted);
  credit(['close_busy'],'protected probe timeout releases',matrix.counts.closedBusy);
  credit(['transaction_cancel'],'protected denied fill and recovery',matrix.counts.cancelled);
  const groups=Object.values(cost).flatMap(v=>[v.short,v.long]);
  const fresh=groups.map(g=>g.cohorts.fresh);
  assert(fresh.every(r=>r.getters.inspect===5*r.n && r.getters.renew===5*r.n));
  credit(getters,'successful found-object getter sets on fresh hits',fresh.reduce((n,r)=>n+2*r.n,0));
  credit(['transaction_update'],'matched owners with verified fresh bytes',
    groups.reduce((n,g)=>n+g.cohorts.stale.updates.renew,0));
  assert.deepEqual(Object.keys(hosted).sort(),inventory.implemented);
  return {inventory,hosted,initial,matrix,cost};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(verify(load('cost'),load('protected'),load('initial')),null,2));
}

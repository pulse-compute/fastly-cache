import assert from 'node:assert/strict';

const roles = ['plain','inspect','renew'];
const transaction = ['seed','stale','follower','verify','missing','seed','deny','seed','change','cold','fresh'];
const expected = {seed:[200,'filled'],hit:[200,'Featured'],deny:[403,'denied'],change:[409,'changed']};
const byRole = fn => Object.fromEntries(roles.map((r,i)=>[r,fn(i)]));
const distribution = xs => {
  const sorted = xs.toSorted((a,b)=>a-b);
  const at = p => sorted[Math.ceil(p*xs.length)-1];
  return [at(.5),at(.95)];
};

// Tuple schema is fixed by trial.as.ts. Host grants ownership through bit 8.
// A missing metric can never grant authority. Never discard a failed invariant.
export function checkArm(rows,i) {
  assert.equal(rows.length,transaction.length);
  const owner = rows[1][2] === 15;
  assert.equal(rows[2] !== null,owner);
  for (const [k,r] of rows.entries()) {
    if (r === null && k===2) continue;
    const op = transaction[k];
    const [before,after,state,ns,cpu,getters,ok,bytes,inserts,updates,cancels,reads,closes,proof] = r;
    assert.equal(r.length,14);
    assert(r.slice(2).every(Number.isSafeInteger));
    assert(ns>=0 && ns<4e9 && cpu>=0);
    assert.equal(closes,1);
    const cold = ['seed','cold'].includes(op);
    const getterCount = cold || i===0 ? 0 : 5;
    assert.deepEqual([getters,ok],[getterCount,getterCount]);
    let status, outcome;
    if (cold) {
      assert.equal(state,8);
      status='miss'; outcome='filled';
    } else if (state===7) {
      assert(['stale','follower','verify','missing','deny','change'].includes(op));
      status=outcome='bypass';
    } else if (state===15) {
      assert(['stale','deny','change','verify','missing'].includes(op));
      if (op==='missing' && i===2) status=outcome='bypass';
      else {
        status=i===2?'revalidate':'miss';
        outcome=op==='stale'||op==='missing' ? (i===2?'refreshed':'filled') : 'cancelled';
      }
    } else {
      assert.equal(state,3);
      assert(['verify','missing','fresh'].includes(op));
      status=outcome='hit';
    }
    assert.deepEqual([before,after],[status,outcome]);
    assert.equal(proof,Number(i!==0 && op!=='missing' && ['hit','revalidate'].includes(status)));
    assert.equal(reads,Number(status==='hit'));
    assert.equal(inserts,Number(outcome==='filled'));
    assert.equal(updates,Number(outcome==='refreshed'));
    assert.equal(cancels,Number(outcome==='cancelled'||state===15 && outcome==='bypass'));
    assert.equal(bytes,8*inserts);
    assert.equal(inserts+updates+cancels,Number(Boolean(state&8)));
  }
  // Only one mutation on the seeded key, even when a stale copy is observed again.
  assert(rows.slice(1,5).filter(Boolean).reduce((n,r)=>n+r[8]+r[9],0)<=1);
  if (owner) {
    assert.equal(rows[2][2],7);
    assert.equal(rows[4][0],'hit');
    if (i===2) assert.equal(rows[3][0],'hit');
  }
  return owner;
}

function diagnostic(round,add,stats) {
  assert.equal(round.length,3);
  const owners = round.map(checkArm);
  stats.nonOwners += owners.filter(v=>!v).length;
  stats.rewriteStale += round.filter(a=>a[1][1]==='filled' && a[3][0]==='bypass').length;
  stats.updates += Number(round[2][1][1]==='refreshed');
  for (const k of [1,2,4,6,8,9,10]) {
    // Do not pair a stale non-owner with an owner, or a non-hit with a hit.
    if ([1,2,4].includes(k) && !owners.every(Boolean)) continue;
    if ([6,8].includes(k) && !round.every(r=>r[k][2]===15)) continue;
    const rows = round.map(r=>r[k]);
    add(transaction[k], rows.map(r=>r[3]), rows);
  }
}

function summarize(samples, timing) {
  const ms = timing==='service';
  const out = {};
  for (const [key,list] of Object.entries(samples)) {
    const measured = list.map(x=>x.times);
    const n = list.length;
    const values = byRole(i=>distribution(measured.map(m=>m[i])));
    const paired = byRole(i=>distribution(measured.map(m=>m[i]-m[0])));
    const row = {n,values,paired};
    if (!ms) {
      const total = field=>byRole(i=>list.reduce((n,{rows})=>n+rows[i][field],0));
      row.cpuMs = byRole(i=>distribution(list.map(({rows})=>rows[i][4])));
      row.cpuTotalMs = total(4);
      row.getters = total(5);
      row.written = total(7);
      row.inserts = total(8);
      row.updates = total(9);
    }
    out[key]=row;
  }
  return out;
}

export function score(samples,route,mode) {
  const ready = Object.entries(samples).filter(([key])=>key.startsWith(route+'-ready-')).map(([,r])=>r);
  assert(ready.length>=2);
  const pop = ready.at(-1).pop;
  assert.match(pop,/^[A-Z0-9]{3,8}$/);
  for (const r of ready.slice(-2)) {
    assert.equal(r.pop,pop);
    assert.deepEqual(r.rows.map(([role,path,site,status,,value])=>[role,path,site,status,value]),
      [...roles,'probe'].map(role=>[role,'ready',pop,200,'ready']));
  }
  const service = mode==='comparison';
  const stats = {pop, readiness:ready.length,batches:0,lost:0,offPath:0,mixed:0,errors:0,timeouts:0};
  if (!service) Object.assign(stats,{nonOwners:0,rewriteStale:0,updates:0});
  const grouped={};
  const windows=[[],[],[]];
  const add = (name,times,rows)=>(grouped[name]??=[]).push({times,rows});
  for (const [key,b] of Object.entries(samples)) {
    if (!key.startsWith(route+'-'+mode+'-')) continue;
    const index = stats.batches++;
    assert.equal(key,route+'-'+mode+'-'+String(index).padStart(3,'0'));
    if (b.error) {stats.lost++;continue;}
    assert.equal(b.batch,index);
    assert.equal(b.mode,mode);
    assert.equal(b.rows.length,service?24:4);
    for (const [role,op,site,status,ms,v] of b.rows) {
      assert(ms>=0 && Number.isInteger(ms));
      if (status===0 || status>=500 || v==='timeout') {
        if (v==='timeout'||status===504) stats.timeouts++;
        else stats.errors++;
        continue;
      }
      if (service) {
        // A subsequent lookup may acquire a miss. Keep its cancellation receipt
        // separate from the matched hit, denial or revision-change comparison.
        if (op!=='seed' && status===200 && v==='cancelled') stats.offPath++;
        else assert.deepEqual([status,v],expected[op]);
      }
      else assert.deepEqual([role,op,status],['probe','trial',200]);
    }
    for (let n=0;n<(service?2:4);n++) {
      const shift = (index*(service?2:4)+n)%3;
      const ordered = a=>roles.map((_,i)=>a[(i+3-shift)%3]);
      const same = row=>row[2]===pop && b.pop===pop;
      if (service) {
        for (const [j,path] of Object.keys(expected).entries()) {
          const offset=n*12+j*3;
          const matches = ordered(b.rows.slice(offset,offset+3));
          assert.deepEqual(matches.map(r=>[r[0],r[1]]),roles.map(role=>[role,path]));
          if (!matches.every(same)) {stats.mixed++;continue;}
          if (matches.every(r=>r[3]===expected[path][0] && r[5]===expected[path][1])) {
            const times = matches.map(r=>r[4]);
            add(path,times);
            if (path==='hit') windows[Math.floor(index/51)].push({times});
          }
        }
      } else {
        const row=b.rows[n];
        if (row[3]!==200) continue;
        if (!same(row)) {stats.mixed++;continue;}
        diagnostic(ordered(row[5]),add,stats);
      }
    }
  }
  const cohorts = summarize(grouped,service?'service':'diagnostic');
  for (const name of service?Object.keys(expected):['stale','follower','missing','change','deny','cold','fresh']) {
    assert(cohorts[name]?.n >= (['fresh','hit'].includes(name)?100:30),route+' '+mode+' '+name);
  }
  assert.equal(stats.batches,service?153:26);
  if (!service) return {stats,cohorts};
  return {stats,cohorts,windows:windows.map(hit=>{
    assert(hit.length>=100);
    return summarize({hit},'service').hit;
  })};
}

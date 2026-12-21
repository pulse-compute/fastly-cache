// Compare the independently installed application with FC-R2. Never inject
// a handler result. Time, stores, backend bytes and cache hostcalls are inputs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { copyFileSync, readFileSync } from 'node:fs';
import { hash } from 'node:crypto';
import { expectedRead } from '../required-read.mjs';
import { origin } from './origin.mjs';

const dir = resolve(process.argv[2]);
const file = join(dir, 'read-host.cjs');
copyFileSync(new URL('./host.cjs', import.meta.url), file);
const check = createRequire(import.meta.url)(file);
const wasm = readFileSync(join(dir, 'out/bin/main.wasm'));
const ms = 1000000, deadline = 20000 * ms;
const limits = { origin: 200000000n, verify: 20000000n, final: 60000000n, send: 20000000n, settle: 50000000n };
const result = { serve:[200,'Featured'], denied:[403,'Denied'], changed:[409,'Changed'],
  expired:[504,'Gateway Timeout'], unavailable:[503,'Unavailable'], invalid:[503,'Invalid'] };
const rows = [];
const wait = 'start select drop', owner = 'start select acquire state';
const hit = owner + ' length body readerClose close';
const publish = owner + ' fetch insert write publish close';
const miss = { ticks:150 };
const timeout = { ticks:150, wake:150*ms, noReady:true };
const skip = { dispatch:149.5*ms, noReady:true };
function run(name, input, events, outcome, model) {
  const [status,body] = result[outcome];
  const host = origin(input);
  const fetches = events.includes('fetch') ? 1 : 0;
  const row = check(wasm, { ...input, guest:'origin', name, events, origin:host, status, body, fetches:input.sendFailure ? 0 : fetches });
  const observations = host.samples;
  assert.equal(observations.dispatch.length, fetches, name);
  // Classify actual work by the host transaction at the send boundary.
  // An owner still holds a transaction, a bypass has closed it, and a
  // skipped or timed out request has never acquired one.
  const observed = row.events.flatMap(event => {
    if (event === 'fetch') {
      if (!row.events.includes('acquire')) return ['fallback-get'];
      const closed = row.events.indexOf('close');
      return [closed >= 0 && closed < row.events.indexOf('fetch') ? 'bypass-get' : 'owner-get'];
    }
    return event === 'insert' ? ['fill'] : event === 'cancel' ? ['cancel'] : [];
  });
  assert(model, name);
  const now = BigInt((input.prior ?? 0) + (input.dispatch ?? 0) + (input.wake ?? 30*ms) +
    (input.sign ?? 0) + (input.delay ?? 0));
  const expected = expectedRead({ mode:'required', admission:'current', clean:true, current:'current',
    attempts:0, permitted:true, clock:{ previous:0n, now, deadline:BigInt(deadline) }, limits,
    returned:now + BigInt(input.poll ?? 0), found:true, valid:true, beforeFill:'current',
    write:'filled', final:'current', ...model });
  assert.equal(expected.at(-1), outcome === 'invalid' ? 'unavailable' : outcome, name);
  assert.deepEqual(observed, expected.filter(e => e.endsWith('-get') || e === 'fill' || e === 'cancel'), name);
  if (observations.dispatch.length) {
    assert(observations.capacity?.open && observations.authority.length >= 2, name);
    assert(observations.authority[1] <= observations.capacity.at && observations.capacity.at <= observations.dispatch[0], name);
  }
  if (observations.dispatch.length) assert.equal(BigInt(observations.dispatch[0]), now, name);
  if (expected.includes('recheck')) assert(observations.authority.length >= 3, name);
  observations.expected = expected;
  observations.observed = observed;
  rows.push({ name, status, events:row.events, attempts:observations.dispatch.length,
    sends:row.sends, ticks:row.ticks, cleanupFailed:row.cleanupFailed, expired:row.expired,
    elapsed:row.elapsed, remainingAtDispatch:observations.dispatch.map(t => deadline-t), ...observations });
}
const timed = {lookup:'timeout'}, skipped = {lookup:'skipped'}, held = {lookup:'miss'};
// Original six FC-R2 scenarios. No GET under the 250 ms residual budget.
run('soft timeout',timeout,wait+' fetch','serve',timed);
run('skip after dispatch',{...skip,wake:0},'start drop fetch','serve',skipped);
run('skip before dispatch',{prior:19750*ms,wake:0},'','unavailable',skipped);
run('one tick timeout',{prior:19749*ms,ticks:1,wake:ms,noReady:true},wait,'unavailable',timed);
run('cleanup delay',{...timeout,block:'drop',delay:19600*ms},wait,'unavailable',timed);
run('cleanup hits deadline',{...timeout,block:'drop',delay:19850*ms},wait,'expired',timed);

// At dispatch the entire profile must still fit, even after signing.
for (const delta of [-1,0,1]) {
  const enough = delta === 1;
  run('waiter slack '+delta,{...timeout,prior:19500*ms,sign:50*ms-delta},
    wait+(enough?' fetch':''),enough?'serve':'unavailable',timed);
  run('owner slack '+delta,{...miss,prior:19500*ms,sign:120*ms-delta},
    enough?publish:owner+' cancel close',enough?'serve':'unavailable',held);
}
run('owner',miss,publish,'serve',held);
run('owner recheck',{...miss,changeAt:2},owner+' cancel close','changed',{...held,current:'changed'});
run('owner revision changes',{...miss,changeAt:3},owner+' fetch cancel close','changed',{...held,beforeFill:'changed'});
run('after publication',{...miss,changeAt:4},publish,'changed',{...held,final:'changed'});
run('owner origin failure',{...miss,value:'Poisoned'},owner+' fetch cancel close','unavailable',{...held,valid:false});
run('uncertain cancel',{...miss,value:'Poisoned',fail:'cancel',cleanup:true},owner+' fetch cancel close','unavailable',{...held,valid:false,cancel:'unknown'});
run('uncertain insert',{...miss,fail:'insert'},owner+' fetch insert close','serve',{...held,write:'unknown'});
run('lost fill ack',{...miss,fail:'publish',cleanup:true},publish,'serve',{...held,write:'unknown'});
run('hit',{...miss,hit:true},hit,'serve',{lookup:'hit'});
run('invalid hit',{...miss,hit:true,hitText:'Poisoned'},hit,'invalid',{lookup:'hit',valid:false});
run('hit revoked',{...miss,hit:true,changeAt:3},hit,'changed',{lookup:'hit',final:'changed'});
run('bypass',{...miss,bypass:true},owner+' close fetch','serve',{lookup:'bypass'});
run('denied',{changeAt:1},'','denied',{...timed,admission:'denied'});
run('revoked waiting',{...timeout,changeAt:2},wait,'changed',{...timed,current:'changed'});
run('revoked fetching',{...timeout,changeAt:3},wait+' fetch','changed',{...timed,final:'changed'});
run('saturated',{...timeout,saturated:true},wait,'unavailable',{...timed,permitted:false});
run('saturated owner',{...miss,saturated:true},owner+' cancel close','unavailable',{...held,permitted:false});
run('drop failure',{...timeout,fail:'drop',cleanup:true},wait,'unavailable',{lookup:'error',clean:false});
run('send failure',{...timeout,sendFailure:true},wait+' fetch','unavailable',{...timed,found:false});
run('bad origin',{...timeout,value:'Poisoned'},wait+' fetch','unavailable',{...timed,valid:false});
run('clock regresses',{...timeout,sign:-1},wait,'expired',{...timed,clock:{ previous:150000000n, now:149999999n, deadline:BigInt(deadline) }});
run('clock fails',{...timeout,clockError:'drop'},wait,'expired',{...timed,clock:null});
run('expires in origin',{...timeout,poll:19850*ms},wait+' fetch','expired',timed);
for (const phase of ['poll','read','close'])
  run('late '+phase,{...timeout,[phase]:200*ms},wait+' fetch','unavailable',{...timed,found:false});
run('signing eats read time',{...timeout,sign:90*ms,poll:110*ms},wait+' fetch','unavailable',{...timed,found:false});
run('no rounding up',{...timeout,sign:ms+1},wait+' fetch','serve',timed);
assert.equal(rows.at(-1).waits[0],198);
const start = rows.length;
run('burst owner',miss,publish,'serve',held);
for (let i=0; i<32; i++) run('burst '+i,timeout,wait+' fetch','serve',timed);
const burst = rows.slice(start);
assert.equal(burst.reduce((n,x) => n+x.attempts,0),33);
assert.equal(burst.filter(x => x.events.includes('insert')).length,1);
console.log(JSON.stringify({ unit:'ns', deadline, limits:Object.fromEntries(Object.entries(limits).map(([k,v])=>[k,Number(v)])),
  wasm:hash('sha256',wasm), scenarios:rows.length, attempts:rows.reduce((n,x)=>n+x.attempts,0),
  sends:rows.reduce((n,x)=>n+x.sends,0), compared:rows.filter(x=>x.expected).length, rows },null,2));

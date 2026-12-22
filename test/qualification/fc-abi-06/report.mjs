// Print the complete numeric comparison without requiring the private QA workspace.
import { load, verifyCost } from './verify.mjs';
const samples = load('cost');
const cost = verifyCost(samples);
const roles = ['plain','inspect','renew'];
const line = (...cells)=>console.log('| '+cells.join(' | ')+' |');
const table = (...cells)=>{
  console.log();
  line(...cells);
  line('---',...cells.slice(1).map(()=> '---:'));
};
const triplet = record=>roles.map(role=>record[role]).join(' / ');
function timings(cohort,scale=1) {
  const pair = a=>a.map(v=>Math.round(v/scale)).join(' / ');
  return [cohort.n,...roles.map(r=>pair(cohort.values[r])),
    pair(cohort.paired.inspect),pair(cohort.paired.renew)];
}

console.log(`# FC-ABI-06 measurements

Each timing cell gives nearest-rank p50 / p95. The two right columns summarize within-round differences from ordinary lookup. Positive values mean slower. Each window contains 102 fresh pairs per arm. All placements agreed. The cost runs recorded no timeouts, transport errors or failed host operations.

## Installed readers

Elapsed milliseconds from the Compute driver through the complete response, including service routing. All three select the required cap. Each comparison uses one key across independent services. The three windows are consecutive. One DEN denial lookup returned a miss cancellation marker and is excluded from the paired denial row. No value was delivered.`);
const headings=['Pairs','Ordinary','Inspect','Refresh','Δ inspect','Δ refresh'];
table('POP and phase',...headings);
for (const [pop,{service}] of Object.entries(cost)) {
  for (const [i,r] of service.windows.entries()) line(pop+' hit '+(i+1),...timings(r));
  for (const [name,r] of Object.entries(service.cohorts)) line(pop+' '+name,...timings(r));
}
console.log(`
## Diagnostic transactions

Elapsed microseconds, including lookup and settlement. The stale owner interval includes the overlapping follower. The missing case masks getter results after real calls. Initial stale seeds and verification reads are outside these comparisons. Counts vary because a non-owner cannot stand in for an owner. All matched participants had the required state.

Each resource column uses ordinary / inspection / refresh order. CPU is the sum of differences of the host's integer millisecond counter. Individual values can round to zero. Getter totals cover the five inspection getters only. Body bytes are successful cache writes. An unchanged refresh replaces one potential full-value fetch under the fixture's revision contract. No remote origin time is imputed.`);
for (const [pop,site] of Object.entries(cost)) for (const [mode,cap] of [['short',150],['long',1000]]) {
  const {stats,cohorts}=site[mode];
  console.log('\n### '+pop+' · '+cap+' ms\n');
  console.log(stats.updates+' refreshes verified across all attempts. '+stats.nonOwners+
    ' first stale lookups lacked ownership. '+stats.rewriteStale+' immediate reads after replacement still observed stale state and bypassed.');
  table('Phase',...headings);
  for (const [name,r] of Object.entries(cohorts)) line(name,...timings(r,1000));
  table('Phase','CPU ms','Getters','Bytes written','Inserts','Updates');
  for (const [name,r] of Object.entries(cohorts))
    line(name,...[r.cpuTotalMs,r.getters,r.written,r.inserts,r.updates].map(triplet));
}

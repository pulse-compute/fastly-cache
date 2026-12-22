// Use the same host adapters as FC-ABI-05 with counters outside the installed runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { resolve, join } = require('node:path');
const { hash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = resolve(process.argv[2]);
const file = name => fs.readFileSync(join(__dirname, name),'utf8');
const { contribution } = require(join(root,'plain/node_modules/@pulse-compute/fastly-cache/builder.cjs'));
const adapters = {
  cache_busy_handle_wait:'hostWait', close_busy:'hostDrop', get_state:'hostState',
  transaction_cancel:'hostCancel', close:'hostClose', get_body:'hostBody',
  transaction_insert:'hostInsert', transaction_update:'hostUpdate'
};
const roles = ['plain','inspect','renew'];
for (const [i, role] of roles.entries()) {
  const owner = role === 'renew';
  const manifest = require(join(root,role,'out/fastly-native-manifest.json'));
  const names = [['lookupRequired','inspectRequired','lookupRequiredForRefresh'][i],'fillWithMetadata','cancel'];
  if (owner) names.push('refresh');
  const modules = names.map(name => {
    const { id, data } = contribution(name, owner);
    const packed = manifest.hostExtensions.contributions.find(c=>c.id===id);
    assert.equal(data.sha256, packed.sha256);
    assert.equal(hash('sha256',data.runtime),packed.definition.runtimeSha256);
    const source = data.source.replace(/@external\("fastly_cache", "(\w+)"\) declare function (\w+)\(([^)]*)\): i32/g,
      (all,op,symbol,args)=>{
        if (name === 'cancel') return all;
        if (adapters[op]) return all.replace(symbol,adapters[op]);
        if (!/^get_(age_ns|max_age_ns|hits|stale_while_revalidate_ns|user_metadata)$/.test(op)) return all;
        const actual = args.split(',').map(a=>a.split(':')[0]).join(',');
        return all.replace(symbol,'host_'+op) + `
function ${symbol}(${args}): i32 {
  calls++
  const rc = host_${op}(${actual})
  if (rc == 0) ok++
  return scenario == "missing" ? 10 : rc
}`;
      });
    return source + data.runtime;
  });
  let carrier = file('../fc-abi-05/participant.as.ts').split('// RUNTIMES')[0]
    .replace('return true }','return now() - start < 4000000000 }')
    .replace('if (select(p, 1, 1000,',`const left = 3750 - i32((now() - start) / 1000000)
  if (left <= 0) return "timeout"
  if (select(p, 1, min(cap, left),`)
    .replace('store<u64>(p+24, 2000000000)','if (scenario == "seed") store<u64>(p+24, 2000000000)')
    .replace('mask | 8','scenario == "seed" ? mask | 8 : mask')
    .replace('return writeBody(h, p, n, end, out)',`const rc = writeBody(h, p, n, end, out)
  if (!rc) volume += load<i32>(out)
  return rc`);
  if (!owner) carrier = carrier.split('function __fastly_cache_refresh(')[0];
  const source = [carrier,...modules,file('trial.as.ts')
    .replace('// RESET',owner?'heldRevision = ""; heldValidator = ""':'')
    .replace('// UPDATE',owner?`else {
      after = __fastly_cache_refresh_run(key, result.get("claim"), 60, revision, "original", 120, true).status
    }`:'')].join('\n');
  fs.writeFileSync(join(root,role+'.ts'),source);
  fs.writeFileSync(join(root,role+'Peer.ts'),source);
}
const participants = roles.concat(roles.map(r=>r+'Peer'));
const dispatcher = participants.map((role,i)=>`import * as ${role} from "./${role}"`).join('\n') +
  '\n' +
  ['begin','finish'].map(op=>{
    const args = op==='begin'?', action: string, cap: i32':'';
    const pass = op==='begin'?', action, cap':'';
    return `function ${op}(i: i32, key: string${args}): string {\n` +
      participants.map((r,i)=>(i<5?`  if (i == ${i}) `:'  ')+`return ${r}.${op}(key${pass})`).join('\n')+'\n}';
  }).join('\n');
const template = file('../fc-abi-05/overlap.as.ts');
const main = template.slice(0,template.indexOf('import *')) + dispatcher + '\n' +
  template.slice(template.indexOf('function check'),template.indexOf('function trial')) +
  file('round.as.ts') + template.slice(template.indexOf('export function _start'))
    .replace('ready-overlap','ready')
    .replace(/result = "\[" \+ trial[^]*?\+ "\]"/,'result = round(id)');
fs.writeFileSync(join(root,'test.ts'),main);
execFileSync(process.execPath,['plain/node_modules/assemblyscript/bin/asc.js','test.ts',
  '--runtime','stub','--use','abort=','-O','-o','probe.wasm'],{cwd:root,stdio:'inherit'});

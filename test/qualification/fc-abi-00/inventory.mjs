// Independent baseline. Don't derive expected calls from the compiler or package.
import assert from 'node:assert/strict';

const moduleName = 'fastly_cache';
const start = ['transaction_lookup_async'];
const acquired = [...start, 'cache_busy_handle_wait', 'get_state'];
const paths = {
  filled: [...acquired, 'transaction_insert', 'close'],
  hit: [...acquired, 'get_length', 'get_body', 'close'],
  cancelled: [...acquired, 'transaction_cancel', 'close'],
  timeout: [...start, 'close_busy'],
  skipped: []
};
const baseline = [...new Set(Object.values(paths).flat())].sort();
const deferred = ['lookup', 'insert', 'transaction_insert_and_stream_back'];
const planned = ['get_age_ns', 'get_max_age_ns', 'get_hits', 'get_stale_while_revalidate_ns',
  'get_user_metadata', 'transaction_update'];
const excluded = ['transaction_lookup', 'replace', 'replace_insert', 'replace_get_age_ns',
  'replace_get_body', 'replace_get_hits', 'replace_get_length', 'replace_get_max_age_ns',
  'replace_get_stale_while_revalidate_ns', 'replace_get_state', 'replace_get_user_metadata'];

export function parseWitx(source) {
  const text = source.replace(/;;[^\n]*/g, '');
  assert.match(text, /\(module\s+\$fastly_cache\b/);
  const names = Array.from(text.matchAll(/\(@interface\s+func\s+\(export\s+"([^"]+)"\)/g), m => m[1]);
  assert.deepEqual(names.sort(), [...baseline, ...planned, ...deferred, ...excluded].sort(), 'Core ABI drift');
  return names;
}

export function importsByModule(imports) {
  const groups = new Map();
  for (const { module, name, kind } of imports) {
    assert.equal(kind, 'function');
    if (!groups.has(module)) groups.set(module, []);
    const entries = groups.get(module);
    assert(!entries.includes(name), 'duplicate import ' + module + '.' + name);
    entries.push(name);
  }
  return Object.fromEntries([...groups.keys()].sort().map(m => [m, groups.get(m).sort()]));
}

const expectedScenarios = {
  'cancel/cancel twice': ['cancelled', 'cancelled'],
  'probe/cancel then refill': ['cancelled', 'filled', 'hit']
};
for (const id of ['optional', 'required']) {
  expectedScenarios[id + '/cold and warm'] = ['filled', 'hit'];
  expectedScenarios[id + '-skip/reserve only'] = ['skipped'];
  expectedScenarios[id + '-gate/publish'] = ['filled', 'hit', 'hit', 'hit'];
  expectedScenarios[id + '-gate/timeout'] = ['filled', 'hit', 'timeout', 'timeout'];
  expectedScenarios[id + '-gate/failure'] = ['cancelled', 'filled', 'hit', 'hit'];
}

// Count only validated Viceroy paths in matching installed builds. Instrumented
// guests check lifecycle behavior but cannot add implementation credit.
export function coverage({ abi, builds, importSets, callsByPath, scenarios }) {
  assert.deepEqual([...abi].sort(), [...baseline, ...planned, ...deferred, ...excluded].sort(), 'Core ABI drift');
  assert.deepEqual(callsByPath, paths, 'execution path drift');
  const invoked = new Map();
  const imported = new Set();
  const ids = [...new Set(Object.keys(expectedScenarios).map(key => key.split('/')[0]))];
  assert.deepEqual(Object.keys(builds).sort(), [...ids, 'plain', 'unused', 'absent', 'cache-only'].sort());
  const core = id => importSets[builds[id].importSet][moduleName] ?? [];
  for (const id of Object.keys(builds)) {
    assert.equal(Boolean(builds[id].instrumented), ['probe', 'cache-only'].includes(id));
    const calls = core(id);
    const wanted = ['plain', 'unused', 'absent'].includes(id) ? [] :
      id === 'cancel' ? baseline.filter(name => name !== 'transaction_insert') : baseline;
    assert.deepEqual([...calls].sort(), wanted, id + ' Core Cache import drift');
    if (!builds[id].instrumented) for (const name of calls) imported.add(name);
  }
  const seen = new Set();
  for (const { id, mode, results } of scenarios) {
    const key = id + '/' + mode;
    assert(!seen.has(key), 'duplicate scenario ' + key);
    seen.add(key);
    assert.deepEqual(results.map(row => row[0]).sort(), expectedScenarios[key], key + ' outcome drift');
    for (const [kind, status, body] of results) {
      if (id === 'cancel') {
        assert.deepEqual([status, body], [200, 'cancelled']);
      } else if (id === 'probe') {
        const probe = { cancelled: 'cancelled:claim:claim', filled: 'filled', hit: 'hit:Featured' };
        assert.deepEqual([status, body], [200, probe[kind]]);
      } else {
        const optional = id.startsWith('optional');
        const success = [200, optional ? 'Home / Featured' : 'Featured'];
        const fallback = optional ? [200, 'Home'] : [503, 'Unavailable'];
        const response = { hit: success, filled: success, skipped: fallback, timeout: fallback,
          cancelled: [503, 'Origin failed'] };
        assert.deepEqual([status, body], response[kind], key + ' response drift');
      }
      for (const name of callsByPath[kind]) {
        assert(core(id).includes(name), id + ' did not import ' + name);
        if (builds[id].instrumented) continue;
        if (!invoked.has(name)) invoked.set(name, new Set());
        invoked.get(name).add(kind);
      }
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(expectedScenarios).sort(), 'missing scenario');
  assert.deepEqual([...imported].sort(), baseline, 'installed union');
  assert.deepEqual([...invoked.keys()].sort(), baseline, 'unexercised import');
  return {
    implemented: invoked.size, adjusted: abi.length - excluded.length, full: abi.length, hosted: 'not measured',
    exercised: Object.fromEntries(baseline.map(name => [name, [...invoked.get(name)].sort()])),
    planned, deferred, excluded
  };
}

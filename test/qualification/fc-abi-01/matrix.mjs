import assert from 'node:assert/strict';

export const getters = ['get_age_ns', 'get_max_age_ns', 'get_hits',
  'get_stale_while_revalidate_ns', 'get_user_metadata'];
export const calls = [...getters, 'transaction_update'];
const unsupported = ['get_hits', 'get_stale_while_revalidate_ns'];
const phases = ['miss', 'fresh', 'seed', 'expired', 'after'];

// Separate link failures from a callable host returning UNSUPPORTED. The empty
// functions below only exercise the Wasm linker. Never run the guest with them.
export function checkImports(module) {
  const bindings = {};
  for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
    assert.equal(kind, 'function');
    const fields = bindings[namespace] ??= {};
    assert(!Object.hasOwn(fields, name));
    fields[name] = () => { throw Error('Link test only'); };
  }
  new WebAssembly.Instance(module, bindings);
  for (const name of calls) {
    const cache = { ...bindings.fastly_cache };
    assert(Object.hasOwn(cache, name));
    delete cache[name];
    assert.throws(() => new WebAssembly.Instance(module, { ...bindings, fastly_cache: cache }),
      WebAssembly.LinkError, name + ' must link before execution');
  }
}

// An absent property means the operation was never called. A nonzero status
// carries no output value. Retain u64 precision all the way through replay.
export function decode(row, name) {
  assert(calls.includes(name));
  if (!Object.hasOwn(row, name)) return 'not-called';
  const data = row[name];
  assert(Array.isArray(data) && Number.isInteger(data[0]));
  const [status, value] = data;
  if (status !== 0) {
    assert.equal(data.length, 1);
    if (status === 5) return 'unsupported';
    if (status === 10) return 'absent';
    throw Error(name + ' failed with status ' + status);
  }
  if (name === 'transaction_update') {
    assert.equal(data.length, 1);
    return 'updated';
  }
  assert.equal(data.length, 2);
  assert.equal(typeof value, 'string');
  if (name === 'get_user_metadata') return value;
  assert.match(value, /^(0|[1-9][0-9]*)$/);
  const numeric = BigInt(value);
  assert(numeric <= 0xffffffffffffffffn);
  return numeric;
}

export function checkSample(sample, host) {
  assert(['local', 'hosted'].includes(host));
  assert.deepEqual(Object.keys(sample).sort(), [...phases].sort());
  const owner = sample.expired.state === 15;
  for (const phase of phases) {
    const row = sample[phase];
    const seed = phase === 'miss' || phase === 'seed';
    const updated = phase === 'after' && owner;
    const fresh = phase === 'fresh' || updated;
    const refreshing = phase === 'expired' && owner;
    const fields = ['state', ...getters];
    if (seed) {
      assert.equal(row.state, 8);
      assert.equal(row.inserted, true);
      fields.push('inserted');
    } else if (fresh) {
      assert.equal(row.state, 3);
      assert.equal(row.body, 'Featured');
      fields.push('body');
    } else {
      assert([7, 15].includes(row.state), 'expected stale object');
      if (refreshing) fields.push('transaction_update');
      else if (row.state === 15) {
        assert.equal(row.cancelled, true);
        fields.push('cancelled');
      }
    }
    assert.deepEqual(Object.keys(row).sort(), fields.sort(), phase + ' operation set');
    assert.equal(decode(row, 'transaction_update'), refreshing ? 'updated' : 'not-called');
    for (const name of getters) {
      const value = decode(row, name);
      if (host === 'local' && unsupported.includes(name)) assert.equal(value, 'unsupported');
      else if (seed) assert.deepEqual(row[name], [10]);
      else if (name === 'get_user_metadata') assert.equal(value, updated ? 'v1:r1:renewed' : 'v1:r1');
      else {
        assert.equal(typeof value, 'bigint');
        const max = fresh ? 60000000000n : 1000000000n;
        if (name === 'get_age_ns') assert.equal(value < max, fresh);
        if (name === 'get_max_age_ns') assert.equal(value, max);
        if (name === 'get_stale_while_revalidate_ns') assert.equal(value, phase === 'fresh' ? 0n : 120000000000n);
      }
    }
  }
  return owner;
}

export function checkTrace(log, sample) {
  const trace = [...log.matchAll(/wiggle abi\{module="fastly_cache" function="(\w+)"\}: result=(.*)/g)];
  const events = trace.map(([, name]) => name);
  const expected = phases.flatMap((phase, i) => [
    'transaction_lookup_async', 'cache_busy_handle_wait', 'get_state', ...getters,
    ['transaction_insert', 'get_body', 'transaction_insert', 'transaction_update', 'get_body'][i], 'close'
  ]);
  assert.deepEqual(events, expected);
  const rows = trace.filter(([, name]) => calls.includes(name));
  for (const phase of phases) {
    for (const name of calls) {
      const value = decode(sample[phase], name);
      if (value === 'not-called') continue;
      const [, op, result] = rows.shift();
      assert.equal(op, name);
      if (value === 'unsupported') assert.match(result, /^Err\(NotAvailable/);
      else if (value === 'absent') assert.equal(result, 'Err(CacheError(Missing))');
      else if (typeof value === 'bigint') assert.equal(result, 'Ok(' + value + ')');
      else assert.equal(result, 'Ok(())');
    }
  }
  assert.equal(rows.length, 0);
}

export function summarize(local, hosted) {
  assert(checkSample(local, 'local'));
  assert.equal(hosted.length, 3);
  const owners = hosted.filter(sample => checkSample(sample, 'hosted')).length;
  assert(owners > 0, 'no hosted update evidence');
  return { owners, nonOwners: hosted.length - owners, invocations: Object.fromEntries(calls.map(name => {
    const count = samples => samples.reduce((n, sample) =>
      n + phases.filter(phase => Object.hasOwn(sample[phase], name)).length, 0);
    return [name, { local: count([local]), hosted: count(hosted) }];
  })) };
}

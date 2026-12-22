// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
'use strict';

const input = name => ({ name, type: 'string' });
const variant = (status, ...fields) => ({ status, fields });
const abi = (name, count) => ({ module: 'fastly_cache', name, parameters: Array(count).fill('i32'), results: ['i32'] });
const key = input('key');
const claim = { ...input('claim'), from: 'lookup', field: 'claim' };
const bypass = variant('bypass', { ...input('reason'), values: ['disabled','stale','unavailable','too-large'] });
const error = variant('error', { ...input('code'), values: ['key','ttl','utf8','claim','budget','lookup','state',
  'read','insert','write','cancel','close'] }, { ...input('outcome'), values: ['not-written','committed','unknown'] });
const id = 'cache-text.v1';
const lookup = { id, operation: 'lookup', inputs: [key],
    wait: { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 },
    variants: [variant('hit', input('text')), variant('miss', input('claim')), bypass, error,
      variant('timeout'), variant('skipped')],
    imports: [abi('transaction_lookup_async',5), abi('get_state',2), abi('get_body',4), abi('transaction_cancel',1), abi('close',1),
      abi('cache_busy_handle_wait',2), abi('close_busy',1), abi('get_length',2)] };

// Both profiles own the same key-bound claim and use the same runtime.
module.exports = {
  lookup,
  lookupRequired: { ...lookup, wait: { ...lookup.wait, capMs: 1000 } },
  fill: { id, operation: 'fill', inputs: [key, claim, input('text'), { name: 'ttlSeconds', type: 'number' }],
    variants: [variant('filled'), bypass, error], imports: [abi('transaction_insert',4)] },
  cancel: { id, operation: 'cancel', inputs: [key, claim],
    variants: [variant('cancelled'), error], imports: [abi('transaction_cancel',1)] }
};

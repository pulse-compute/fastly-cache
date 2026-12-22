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

const inspect = {
  ...lookup,
  variants: lookup.variants.map(v => v.status === 'hit'
    ? variant('hit', ...v.fields, input('ageNs'), input('maxAgeNs'), input('remainingNs'),
      input('hits'), input('staleWhileRevalidateNs'), input('revision'), input('validator')) : v),
  imports: [...lookup.imports, abi('get_age_ns', 2), abi('get_max_age_ns', 2),
    abi('get_hits', 2), abi('get_stale_while_revalidate_ns', 2), abi('get_user_metadata', 4)]
};
const owner = { ...inspect, variants: [...inspect.variants,
  variant('revalidate', input('claim'), ...inspect.variants[0].fields.slice(1))] };
const required = profile => ({ ...profile, wait: { ...profile.wait, capMs: 1000 } });

const fill = { id, operation: 'fill', inputs: [key, claim, input('text'), { name: 'ttlSeconds', type: 'number' }],
  variants: [variant('filled'), bypass, error], imports: [abi('transaction_insert',4)] };
const metadataError = variant('error', { ...error.fields[0], values: [...error.fields[0].values, 'metadata'] },
  error.fields[1]);

// All profiles have one canonical lookup and the same key-bound claim.
module.exports = {
  lookup,
  lookupRequired: required(lookup),
  inspect,
  inspectRequired: required(inspect),
  lookupForRefresh: owner,
  lookupRequiredForRefresh: required(owner),
  refresh: { id, operation: 'refresh', inputs: [key, claim, { name: 'ttlSeconds', type: 'number' },
    input('revision'), input('validator'), { name: 'staleWhileRevalidateSeconds', type: 'number' },
    { name: 'permitted', type: 'boolean' }],
    variants: [variant('refreshed'), variant('ineligible'),
      variant('error', { ...input('code'), values: ['claim','update','close','budget','cancel'] }, error.fields[1])],
    imports: [abi('transaction_update', 3)] },
  fill,
  fillWithMetadata: { ...fill, inputs: [...fill.inputs, input('revision'), input('validator'),
    { name: 'staleWhileRevalidateSeconds', type: 'number' }],
    variants: [variant('filled'), bypass, metadataError] },
  cancel: { id, operation: 'cancel', inputs: [key, claim],
    variants: [variant('cancelled'), error], imports: [abi('transaction_cancel',1)] }
};

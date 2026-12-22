// Proposed declarations only, outside the packed package. Keep the canonical
// lookup producer so existing fill/cancel claim placement still applies.
import base from '../../../definitions.cjs';

const field = (name, type = 'string') => ({ name, type });
const hostcall = (name, count) => ({
  module: 'fastly_cache', name, parameters: Array(count).fill('i32'), results: ['i32']
});
const readings = ['ageNs', 'maxAgeNs', 'remainingNs', 'hits', 'staleWhileRevalidateNs',
  'revision', 'validator'].map(name => field(name));
const proof = [field('revision'), field('validator'), field('staleWhileRevalidateSeconds', 'number')];

function inspect(lookup, refresh) {
  const variants = lookup.variants.map(v => v.status === 'hit' ?
    { status: 'hit', fields: [...v.fields, ...readings] } : v);
  if (refresh) variants.push({ status: 'revalidate', fields: [field('claim'), ...readings] });
  return { ...lookup, variants, imports: [
    ...lookup.imports, hostcall('get_age_ns', 2), hostcall('get_max_age_ns', 2),
    hostcall('get_hits', 2), hostcall('get_stale_while_revalidate_ns', 2), hostcall('get_user_metadata', 4)
  ] };
}

export const proposed = {
  inspect: inspect(base.lookup, false),
  inspectRequired: inspect(base.lookupRequired, false),
  lookupForRefresh: inspect(base.lookup, true),
  lookupRequiredForRefresh: inspect(base.lookupRequired, true),
  fillWithMetadata: { ...base.fill, inputs: [...base.fill.inputs, ...proof] },
  refresh: {
    id: base.lookup.id, operation: 'refresh',
    inputs: [field('key'), { ...field('claim'), from: 'lookup', field: 'claim' },
      field('ttlSeconds', 'number'), ...proof],
    variants: [{ status: 'refreshed', fields: [] }, { status: 'ineligible', fields: [] },
      { status: 'error', fields: [
        { ...field('code'), values: ['claim', 'update', 'close', 'budget', 'cancel'] },
        { ...field('outcome'), values: ['not-written', 'committed', 'unknown'] }
      ] }],
    imports: [hostcall('transaction_update', 3)]
  }
};

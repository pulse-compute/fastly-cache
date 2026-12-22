import type { PulseContext } from '@pulse-compute/runtime';
import { inspect, fill } from '@pulse-compute/fastly-cache';

// Synthetic diagnostic response. Only the representation goes into the cache.
export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await inspect(ctx, key);
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text(found.text, { headers: {
      'cache-control': 'private, no-store',
      'x-age-ns': found.ageNs || 'unavailable',
      'x-max-age-ns': found.maxAgeNs || 'unavailable',
      'x-remaining-ns': found.remainingNs || 'unavailable'
    } });
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Featured', { headers: { 'cache-control': 'private, no-store' } });
  }
  return ctx.text('Unavailable', { status: 503 });
}

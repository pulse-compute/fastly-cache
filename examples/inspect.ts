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
      'x-cache-outcome': 'hit',
      'x-pop': ctx.fastly.pop || 'unknown',
      'x-region': ctx.fastly.region || 'unknown',
      'x-hits': found.hits || 'unavailable',
      'x-swr-ns': found.staleWhileRevalidateNs || 'unavailable',
      'x-age-ns': found.ageNs || 'unavailable',
      'x-max-age-ns': found.maxAgeNs || 'unavailable',
      'x-remaining-ns': found.remainingNs || 'unavailable'
    } });
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Featured', { headers: {
      'cache-control': 'private, no-store',
      'x-pop': ctx.fastly.pop || 'unknown',
      'x-region': ctx.fastly.region || 'unknown',
      'x-cache-outcome': 'filled'
    } });
  }
  return ctx.text('Unavailable', { status: 503 });
}

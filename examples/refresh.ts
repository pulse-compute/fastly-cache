import type { PulseContext } from '@pulse-compute/runtime';
import { lookupRequiredForRefresh, fillWithMetadata, refresh, cancel } from '@pulse-compute/fastly-cache';

// A trusted publication switch selects an immutable public representation.
// In a protected reader, also recheck the caller's access after every wait.
export default async function handler(ctx: PulseContext) {
  const published = await ctx.config.get('published');
  if (published !== 'r1' && published !== 'r2') return ctx.text('Denied', { status: 403 });
  const key = 'site:global:home:public:highlight:' + published + ':v1:utf8';
  const found = await lookupRequiredForRefresh(ctx, key);
  const current = await ctx.config.get('published');
  if (current !== published) {
    if (found.status === 'miss' || found.status === 'revalidate') {
      const stopped = await cancel(ctx, key, found.claim);
    }
    return ctx.text('Changed', { status: 409 });
  }

  // This small catalog makes both authority inputs independent of the cache.
  const revision = current === 'r1' ? 'r1' : 'r2';
  const permitted = current === published;
  const value = current === 'r1' ? 'Featured' : 'Replaced';
  const validator = current === 'r1' ? 'original' : 'replacement';
  if (found.status === 'hit') {
    if (found.text === value) return ctx.text(found.text);
  } else if (found.status === 'miss') {
    const filled = await fillWithMetadata(ctx, key, found.claim, value, 60, revision, validator, 30);
    if (filled.status === 'filled') return ctx.text(value);
  } else if (found.status === 'revalidate') {
    const renewed = await refresh(ctx, key, found.claim, 60, revision, validator, 30, permitted);
    if (renewed.status === 'refreshed') return ctx.text(value);
  }
  return ctx.text('Unavailable', { status: 503 });
}

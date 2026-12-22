import type { PulseContext } from '@pulse-compute/runtime';
import { lookupForRefresh, refresh, fillWithMetadata, cancel } from '@pulse-compute/fastly-cache';

// Synthetic decisions only. No caller-supplied content, keys or credentials.
export default async function handler(ctx: PulseContext) {
  const path = ctx.req.path;
  if (path === '/ready') return ctx.text('ready');
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookupForRefresh(ctx, key);
  const permitted = path !== '/deny';
  const winner = path === '/changed' ? 'r2' : 'r1';
  const validator = path === '/different' ? 'other' : 'original';
  if (found.status === 'hit') {
    if (!permitted || found.revision !== winner || found.validator !== validator) return ctx.text('withheld');
    return ctx.text(found.text, { headers: {
      'cache-control': 'private, no-store',
      'x-max-age': found.maxAgeNs || 'unknown', 'x-age': found.ageNs || 'unknown',
      'x-window': found.staleWhileRevalidateNs || 'unknown'
    } });
  }
  if (found.status === 'miss') {
    if (path === '/wrong-kind') {
      // Deliberately violate the type contract to exercise the runtime guard.
      const cold = await refresh(ctx, key, found.claim, 60, winner, validator, 30, permitted);
      return ctx.text(cold.status);
    }
    if (path !== '/seed') {
      const released = await cancel(ctx, key, found.claim);
      return ctx.text(released.status);
    }
    const saved = await fillWithMetadata(ctx, key, found.claim, 'Featured', 1, 'r1', 'original', 120);
    return ctx.text(saved.status);
  }
  if (found.status !== 'revalidate') return ctx.text(found.status);
  if (path === '/cancel' || path === '/seed') {
    const stopped = await cancel(ctx, key, found.claim);
    return ctx.text(stopped.status);
  }
  if (path === '/wrong-fill') {
    const bad = await fillWithMetadata(ctx, key, found.claim, 'Changed', 1, 'r1', 'original', 120);
    return ctx.text(bad.status);
  }
  if (path === '/abandon') return ctx.text('abandoned');
  const ttl = path === '/bad-ttl' ? 301 : 60;
  const result = await refresh(ctx, key, found.claim, ttl, winner, validator, 30, permitted);
  if (path === '/duplicate') {
    const again = await refresh(ctx, key, found.claim, 60, winner, validator, 30, permitted);
    return ctx.text(result.status + ':' + again.status);
  }
  if (result.status === 'error') return ctx.text(result.code + ':' + result.outcome);
  return ctx.text(result.status, { headers: { 'cache-control': 'private, no-store' } });
}

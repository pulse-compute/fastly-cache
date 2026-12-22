import type { PulseContext } from '@pulse-compute/runtime';
import { lookupRequired as read, fillWithMetadata, cancel } from '@pulse-compute/fastly-cache';

// Private synthetic namespace. Only the driver supplies the round identifier.
export default async function handler(ctx: PulseContext) {
  const path = ctx.req.path;
  if (path === '/ready') return ctx.text('ready');
  const tag = ctx.req.header('x-round') || '';
  const key = 'test:global:' + tag + ':public:page:r1:v1:utf8';
  const found = await read(ctx, key);
  const denied = path === '/deny';
  const changed = path === '/change';
  if (found.status === 'hit') {
    if (denied) return ctx.text('denied', { status: 403 });
    if (changed) return ctx.text('changed', { status: 409 });
    if (found.text !== 'Featured') return ctx.text('wrong', { status: 502 });
    return ctx.text(found.text, { headers: { 'cache-control': 'private, no-store' } });
  }
  // OWNER
  if (found.status !== 'miss') return ctx.text(found.status);
  if (denied || changed || path !== '/seed') {
    const released = await cancel(ctx, key, found.claim);
    return ctx.text(released.status);
  }
  const saved = await fillWithMetadata(ctx, key, found.claim, 'Featured', 120, 'r1', 'original', 30);
  return ctx.text(saved.status);
}

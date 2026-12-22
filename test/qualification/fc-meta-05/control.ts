import type { PulseContext } from '@pulse-compute/runtime';
import { lookupRequired, fill, cancel } from '@pulse-compute/fastly-cache';

export default async function handler(ctx: PulseContext) {
  const revision = await ctx.config.get('published');
  if (revision !== 'r1') return ctx.text('Denied', { status: 403, headers: { 'cache-control': 'private, no-store' } });
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookupRequired(ctx, key);
  const current = await ctx.config.get('published');
  if (current !== revision) {
    if (found.status === 'miss') {
      const released = await cancel(ctx, key, found.claim);
    }
    return ctx.text('Changed', { status: 409, headers: { 'cache-control': 'private, no-store' } });
  }

  let value = '';
  if (found.status === 'hit') {
    if (found.text === 'Featured') value = found.text;
  } else if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') value = 'Featured';
  }

  if (value === '') return ctx.text('Unavailable', { status: 503, headers: { 'cache-control': 'private, no-store' } });
  return ctx.text(value, { headers: { 'cache-control': 'private, no-store' } });
}

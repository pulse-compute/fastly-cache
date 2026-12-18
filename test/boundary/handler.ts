import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill, cancel } from '@pulse-compute/fastly-cache';

export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const wrong = 'site:global:home:public:highlight:r2:v1:utf8';
  const found = await lookup(ctx, key);
  if (found.status === 'hit') return ctx.text('hit:' + found.text);
  if (found.status !== 'miss') return ctx.text(found.status);
  if (ctx.req.path === '/early') return ctx.text('early');
  if (ctx.req.path === '/cancel') {
    const first = await cancel(ctx, key, found.claim);
    const again = await cancel(ctx, key, found.claim);
    const late = await fill(ctx, key, found.claim, 'late', 30);
    if (again.status !== 'error' || late.status !== 'error') return ctx.text('unexpected');
    return ctx.text(first.status + ':' + again.code + ':' + late.code);
  }
  if (ctx.req.path === '/wrong') {
    const denied = await fill(ctx, wrong, found.claim, 'wrong', 30);
    const refused = await cancel(ctx, wrong, found.claim);
    if (denied.status !== 'error' || denied.code !== 'claim') return ctx.text('unexpected');
    if (refused.status !== 'error' || refused.code !== 'claim') return ctx.text('unexpected');
  }
  if (ctx.req.path === '/await') {
    const value = await ctx.fetch('https://origin.test/value').text();
    const saved = await fill(ctx, key, found.claim, value, 30);
    return ctx.text(saved.status + ':' + value);
  }
  const saved = await fill(ctx, key, found.claim, 'Featured', 30);
  if (saved.status === 'error') return ctx.text(saved.code + '/' + saved.outcome, { status: 503 });
  if (ctx.req.path === '/duplicate') {
    const again = await fill(ctx, key, found.claim, 'late', 30);
    const late = await cancel(ctx, key, found.claim);
    if (again.status !== 'error' || late.status !== 'error') return ctx.text('unexpected');
    return ctx.text(saved.status + ':' + again.code + ':' + late.code);
  }
  return ctx.text(saved.status);
}

// Qualification example. Use a dedicated budgeted "result" binding. The
// immutable public revision has one exact representation. Replace the
// fixture checks with fresh application authority and capacity decisions.
import type { PulseContext } from '@pulse-compute/runtime';
import { s3 } from '@pulse-compute/s3';
import { lookup, fill, cancel } from '@pulse-compute/fastly-cache';

const handler = async (ctx: PulseContext) => {
  const admitted = await ctx.config.get('published');
  if (admitted !== 'r1') return ctx.text('Denied', { status: 403 });
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookup(ctx, key);
  const current = await ctx.config.get('published');
  if (current !== admitted) {
    if (found.status === 'miss') { const dropped = await cancel(ctx, key, found.claim); }
    return ctx.text('Changed', { status: 409 });
  }
  let value = '';
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid', { status: 503 });
    value = found.text;
  } else {
    if (found.status !== 'miss' && found.status !== 'timeout' &&
        found.status !== 'skipped' && found.status !== 'bypass') return ctx.text('Unavailable', { status: 503 });
    const capacity = await ctx.config.get('capacity');
    if (capacity !== 'open') {
      if (found.status === 'miss') { const released = await cancel(ctx, key, found.claim); }
      return ctx.text('Unavailable', { status: 503 });
    }
    const object = await s3.getText(ctx, 'result', 'r1.txt');
    if (object.status !== 'found' || object.byteLength !== 8 || object.text !== 'Featured' ||
        object.sha256 !== 'c533cafab69e4033784a7d3857a806e551a95fee2ce47207bdd9a5528a24fb25') {
      if (found.status === 'miss') { const invalid = await cancel(ctx, key, found.claim); }
      return ctx.text('Unavailable', { status: 503 });
    }
    value = object.text;
    if (found.status === 'miss') {
      const winner = await ctx.config.get('published');
      if (winner !== admitted) {
        const stale = await cancel(ctx, key, found.claim);
        return ctx.text('Changed', { status: 409 });
      }
      // Verified origin bytes can still be used after an uncertain fill.
      const saved = await fill(ctx, key, found.claim, value, 30);
    }
  }
  const latest = await ctx.config.get('published');
  if (latest !== admitted) return ctx.text('Changed', { status: 409 });
  return ctx.text(value);
};
export default handler;

// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill } from '@pulse-compute/fastly-cache';

// A public page with a precomputed, optional highlight.
export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookup(ctx, key);
  if (found.status === 'timeout' || found.status === 'skipped') return ctx.text('Home');
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text('Home / ' + found.text);
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Home / Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}

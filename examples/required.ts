// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
import type { PulseContext } from '@pulse-compute/runtime';
import { lookupRequired, fill } from '@pulse-compute/fastly-cache';

// The same public revision is the entire response here.
export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookupRequired(ctx, key);
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text(found.text);
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}

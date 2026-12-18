import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill, cancel } from '@pulse-compute/fastly-cache';

export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookup(ctx, key);
  if (found.status === 'miss') {
    const stopped = await cancel(ctx, key, found.claim);
    return ctx.text(stopped.status);
  }
  return ctx.text(found.status);
}

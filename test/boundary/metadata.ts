import type { PulseContext } from '@pulse-compute/runtime';
import { inspect, fillWithMetadata } from '@pulse-compute/fastly-cache';

// Synthetic fixture only. The installed runner substitutes a multibyte validator
// so the complete v1 record occupies exactly 256 UTF-8 bytes.
export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const expected = 'EXACT_LIMIT';
  const found = await inspect(ctx, key);
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('invalid');
    if (found.revision === '' && found.validator === '') return ctx.text('text-only');
    if (found.revision === 'r1' && found.validator === expected) return ctx.text('matched');
    return ctx.text('mismatch');
  }
  if (found.status !== 'miss') return ctx.text(found.status);
  const path = ctx.req.path;
  const revision = path === '/revision' ? 'r2' : 'r1';
  const token = path === '/oversize' ? expected + 'x' : path === '/empty' ? '' :
    path === '/delimiter' ? 'a:b' : expected;
  const windowSeconds = path === '/zero' ? 0 : path === '/large' ? 301 :
    path === '/fraction' ? 1.5 : 120;
  const saved = await fillWithMetadata(ctx, key, found.claim, 'Featured', 30, revision, token, windowSeconds);
  if (saved.status === 'error') return ctx.text(saved.code + ':' + saved.outcome);
  return ctx.text(saved.status);
}

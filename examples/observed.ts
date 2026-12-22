import type { PulseContext } from '@pulse-compute/runtime';
import { lookupRequired, fill, cancel } from '@pulse-compute/fastly-cache';

// A trusted deployment chooses the observation mode. Never let a client
// request diagnostics with a query parameter or a request header.
export default async function handler(ctx: PulseContext) {
  const revision = await ctx.config.get('published');
  if (revision !== 'r1') return ctx.text('Denied', { status: 403, headers: { 'cache-control': 'private, no-store' } });
  const mode = await ctx.config.get('cache_observation');
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookupRequired(ctx, key);
  const current = await ctx.config.get('published');
  if (current !== revision) {
    if (found.status === 'miss') {
      const released = await cancel(ctx, key, found.claim);
    }
    return ctx.text('Changed', { status: 409, headers: { 'cache-control': 'private, no-store' } });
  }

  let outcome: string = found.status;
  let value = '';
  if (found.status === 'hit') {
    if (found.text === 'Featured') value = found.text;
    else outcome = 'invalid';
  } else if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    outcome = saved.status === 'filled' ? 'filled' : 'fill-' + saved.status;
    if (saved.status === 'filled') value = 'Featured';
  }

  // Only the representation enters the cache. Observe this invocation after
  // the transaction closes, even if the fill or lookup was unsuccessful.
  if (mode === 'log' || mode === 'headers') {
    const pop = ctx.fastly.pop || 'unknown';
    const region = ctx.fastly.region || 'unknown';
    const trace = ctx.fastly.traceId || 'unknown';
    const country = ctx.fastly.geo.countryCode || 'unknown';
    const subdivision = ctx.fastly.geo.region || 'unknown';
    const isMobile = ctx.fastly.device.isMobile;
    const isTablet = ctx.fastly.device.isTablet;
    const isBot = ctx.fastly.device.isBot;
    const mobile = isMobile === undefined ? 'unknown' : isMobile ? 'true' : 'false';
    const tablet = isTablet === undefined ? 'unknown' : isTablet ? 'true' : 'false';
    const bot = isBot === undefined ? 'unknown' : isBot ? 'true' : 'false';
    ctx.log.info('cache.read.v1 outcome=' + outcome + ' pop=' + pop + ' region=' + region +
      ' trace=' + trace + ' country=' + country + ' subdivision=' + subdivision +
      ' mobile=' + mobile + ' tablet=' + tablet + ' bot=' + bot);
    if (mode === 'headers' && value !== '') {
      return ctx.text(value, { headers: {
        'cache-control': 'private, no-store',
        'x-pulse-cache': outcome,
        'x-pulse-pop': pop,
        'x-pulse-region': region,
        'x-pulse-trace-id': trace,
        'x-pulse-country': country,
        'x-pulse-subdivision': subdivision,
        'x-pulse-mobile': mobile,
        'x-pulse-tablet': tablet,
        'x-pulse-bot': bot
      } });
    }
  }
  if (value === '') return ctx.text('Unavailable', { status: 503, headers: { 'cache-control': 'private, no-store' } });
  return ctx.text(value, { headers: { 'cache-control': 'private, no-store' } });
}

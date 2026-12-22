// Compare the JS provider to the Native reader without using the Native-only cache package.
import { Router } from '@pulse-compute/runtime';
const app = new Router();
app.get('/fill', async ctx => {
  const isMobile = ctx.fastly.device.isMobile;
  const isTablet = ctx.fastly.device.isTablet;
  const isBot = ctx.fastly.device.isBot;
  const mobile = isMobile === undefined ? 'unknown' : isMobile ? 'true' : 'false';
  const tablet = isTablet === undefined ? 'unknown' : isTablet ? 'true' : 'false';
  const bot = isBot === undefined ? 'unknown' : isBot ? 'true' : 'false';
  return ctx.text('Featured', { headers: {
    'cache-control': 'private, no-store',
    'x-pulse-pop': ctx.fastly.pop || 'unknown',
    'x-pulse-region': ctx.fastly.region || 'unknown',
    'x-pulse-trace-id': ctx.fastly.traceId || 'unknown',
    'x-pulse-country': ctx.fastly.geo.countryCode || 'unknown',
    'x-pulse-subdivision': ctx.fastly.geo.region || 'unknown',
    'x-pulse-mobile': mobile,
    'x-pulse-tablet': tablet,
    'x-pulse-bot': bot
  } });
});
export default app;

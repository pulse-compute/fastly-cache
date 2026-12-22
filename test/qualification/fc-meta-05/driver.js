// Synthetic clients only. Never forward incoming headers to a reader.
import { env } from 'fastly:env';
import { CacheOverride } from 'fastly:cache-override';
const agents = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPad; CPU OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  null
];
const fields = ['cache', 'pop', 'region', 'trace-id', 'country', 'subdivision', 'mobile', 'tablet', 'bot'];
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' }
});

async function sample(role, agent) {
  const headers = { 'cache-control': 'no-cache', 'fastly-debug': '1' };
  for (const field of fields) headers['x-pulse-' + field] = 'spoof';
  if (agents[agent]) headers['user-agent'] = agents[agent];
  const start = Date.now();
  try {
    const res = await fetch('https://' + role + '.test/fill', {
      backend: role, headers, cacheOverride: new CacheOverride('pass')
    });
    const body = await res.text();
    const ms = Date.now() - start;
    const serving = (res.headers.get('x-served-by') || '').match(/-([A-Z0-9]{3,8})$/);
    const metadata = {};
    for (const field of fields) {
      const v = res.headers.get('x-pulse-' + field);
      if (v !== null) metadata[field] = v.length <= 64 ? v : 'invalid';
    }
    return { role, agent, status: res.status, ms, match: body === 'Featured',
      private: res.headers.get('cache-control') === 'private, no-store',
      site: serving?.[1] || null, metadata };
  } catch {
    return { role, agent, status: 0, ms: Date.now() - start };
  }
}

async function run(req) {
  const bytes = new TextEncoder().encode(req.headers.get('x-control') || '');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const guard = Array.from(digest, x => x.toString(16).padStart(2, '0')).join('');
  if (req.method !== 'GET' || guard !== 'CONTROL_SHA256') return reply(null, 403);
  const url = new URL(req.url);
  const batch = Number(url.searchParams.get('batch'));
  const parity = url.pathname === '/parity';
  if (!Number.isInteger(batch) || batch < 0 || batch > 999) return reply(null, 400);
  const rows = [];
  for (let i = 0; i < (parity ? 4 : 6); i++) {
    const roles = parity ? ['observed', 'js'] : ['control', 'off', 'observed'];
    const position = (batch + i) % roles.length;
    const order = roles.slice(position).concat(roles.slice(0, position));
    if (batch % 2) order.reverse();
    for (const role of order) rows.push(await sample(role, (batch + i) % agents.length));
  }
  return reply({ pop: env('FASTLY_POP'), region: env('FASTLY_REGION'), batch, rows });
}
addEventListener('fetch', event => event.respondWith(run(event.request)));

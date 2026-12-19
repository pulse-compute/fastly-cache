import { CacheOverride } from 'fastly:cache-override';
import { env } from 'fastly:env';
import { plan, roles, content, matches, reply } from './plan.mjs';

// Do not acknowledge an unobserved drop. The external audit replays the
// entire trace, including the provider's original grant and decision.
function dropped(row, diagnostic) {
  if (row.label !== 'timeout') return false;
  if (!diagnostic) return true;
  if (!row.raw) return false;
  const fields = row.raw.split(',').map(Number);
  return fields.length === 32 && fields[4] === 0 && fields[8] > 0 &&
    fields[16] === 1 && fields[17] === 0 && fields[19] === 0;
}

function pop(response) {
  return /^cache-[a-z0-9-]+-([A-Z0-9]{3,8})$/.exec((response.headers.get('x-served-by') || '').trim())?.[1] || null;
}
const send = (backend, path, token) => fetch('https://' + backend + '.test/' + path, {
  backend, cacheOverride: new CacheOverride('pass'),
  headers: { 'x-access': token, 'fastly-debug': '1', 'cache-control': 'no-cache' }
});
async function handle(req) {
  if (!await matches(req.headers.get('x-control'), 'CONTROL_SHA256')) return reply(403);
  const route = new URL(req.url).pathname.slice(1);
  const access = req.headers.get('x-access');
  const result = { edge: env('FASTLY_POP') || 'local', requests: [], signals: [] };
  const finish = () => reply(200, JSON.stringify(result));
  if (route === 'ping' || route === 'events') {
    const r = await send('origin', route, access + '.0000.00');
    if (r.status !== 200) return reply(503);
    result.origin = pop(r);
    result.data = route === 'ping' ? await r.text() : await r.json();
    return finish();
  }
  if (route.startsWith('deny-')) {
    const role = route.slice(5);
    if (role !== 'origin' && !Object.hasOwn(roles, role)) return reply(400);
    const direct = role === 'origin';
    result.requests = await Promise.all(Array.from({ length: 12 }, async () => {
      try {
        const r = await send(role, direct ? 'current' : 'page', 'invalid');
        return { status: r.status, pop: pop(r), denied: (await r.text()) === (direct ? '' : 'denied') };
      } catch { return { status: 0 }; }
    }));
    return finish();
  }
  const t = plan.find(row => row.id === route);
  if (!t) return reply(400);
  result.id = t.id;
  async function signal(op) {
    const start = Date.now();
    const r = await send('origin', op, access + '.' + t.id + '.00');
    await r.arrayBuffer();
    result.signals.push({ op, status: r.status, pop: pop(r), ms: Date.now() - start });
    return r.status === 200;
  }
  async function get(i) {
    const who = String(i).padStart(2, '0');
    const row = { who, status: 0 };
    result.requests.push(row);
    const start = Date.now();
    try {
      const r = await send(t.role, 'page', access + '.' + t.id + '.' + who);
      const text = await r.text();
      const raw = r.headers.get('x-fcq-01');
      const label = r.headers.get('x-result');
      row.status = r.status;
      row.pop = pop(r);
      row.label = ['filled','hit','skipped','timeout'].includes(label) ? label : label === null ? null : 'other';
      row.body = text === content(t) ? 'exact' :
        ['denied','Gateway Timeout','omitted','unavailable'].includes(text) ? text : 'other';
      row.raw = raw === null ? null : /^[-,0-9]{1,1024}$/.test(raw) ? raw : 'invalid';
    } catch { row.transport = true; }
    row.ms = Date.now() - start;
    return row;
  }
  if (!await signal('start')) return finish();
  let admitted = false;
  for (let i = 0; i < 6 && !admitted; i++) admitted = await signal('prime');
  if (!admitted) return finish();
  if (['prompt','slow','revoke'].includes(t.mode)) {
    const owner = get(0);
    if (await signal('held')) {
      const count = t.mode === 'revoke' ? 2 : 11;
      const followers = await Promise.all(Array.from({ length: count }, (_, i) => get(i + 1)));
      if (t.mode === 'slow' && followers.every(r => dropped(r, t.diagnostic))) {
        await signal('dropped');
      }
    }
    await owner;
  } else if (t.mode === 'skip') {
    await Promise.all([get(0), get(1)]);
  } else await get(0);
  if (['cancel','interrupt','skip'].includes(t.mode)) await get(12);
  await get(13);
  return finish();
}
addEventListener('fetch', e => e.respondWith(handle(e.request).catch(() => reply(503))));

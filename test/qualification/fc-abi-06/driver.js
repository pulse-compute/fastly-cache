// Synthetic clients only. Never forward incoming headers to a reader.
import { env } from 'fastly:env';
import { CacheOverride } from 'fastly:cache-override';
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' }
});

async function sample(role, path, id) {
  const headers = { 'x-round':id, 'x-abi-run':id, 'fastly-debug':'1' };
  const start = Date.now();
  try {
    const res = await fetch('https://' + role + '.test/' + path, {
      backend: role, headers, cacheOverride: new CacheOverride('pass')
    });
    const body = await res.text();
    const ms = Date.now() - start;
    const site = (res.headers.get('x-served-by') || '').match(/-([A-Z0-9]{3,8})$/)?.[1] || null;
    const value = role === 'probe' && path !== 'ready' && res.status === 200 ? JSON.parse(body)
      : ['ready','Featured','filled','timeout','skipped','denied','changed','cancelled','bypass','error'].includes(body)
        ? body : 'unexpected';
    return [role, path, site, res.status, ms, value];
  } catch {
    return [role, path, null, 0, Date.now()-start, 'transport'];
  }
}

async function run(req) {
  const bytes = new TextEncoder().encode(req.headers.get('x-control') || '');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const guard = Array.from(digest, x => x.toString(16).padStart(2, '0')).join('');
  if (req.method !== 'GET' || guard !== 'CONTROL_SHA256') return reply(null, 403);
  const url = new URL(req.url);
  const mode = url.pathname.slice(1);
  const batch = Number(url.searchParams.get('batch'));
  if (!Number.isInteger(batch) || batch < 0 || batch > 999 ||
      !['ready','comparison','short','long'].includes(mode)) return reply(null, 400);
  const rows = [];
  const arms = ['plain','inspect','renew'];
  const count = mode === 'ready' ? 1 : mode === 'comparison' ? 2 : 4;
  for (let i=0; i<count; i++) {
    const shift = (batch*count+i)%3;
    const id = shift.toString() + (mode === 'short' ? '0':'1') + crypto.randomUUID().replaceAll('-','').slice(2);
    if (mode === 'ready') {
      for (const role of [...arms,'probe']) rows.push(await sample(role,'ready',''));
    } else if (mode === 'comparison') {
      for (const path of ['seed','hit','deny','change']) {
        for (let j=0; j<3; j++) rows.push(await sample(arms[(j+shift)%3],path,id));
      }
    } else {
      rows.push(await sample('probe','trial',id));
    }
  }
  return reply({ pop:env('FASTLY_POP'), batch, mode, rows });
}
addEventListener('fetch', event => event.respondWith(run(event.request)));

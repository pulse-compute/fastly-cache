import { CoreCache } from 'fastly:cache';
import { env } from 'fastly:env';
import { KVStore } from 'fastly:kv-store';
import { plan, key, content, optional, matches, reply } from './plan.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const trial = id => plan.find(t => t.id === id);

async function serve(req, store, log) {
  const op = new URL(req.url).pathname.slice(1);
  if (op === 'ping') return reply(200, 'fcq02');
  const [access, epoch, who, extra] = (req.headers.get('x-access') || '').split('.');
  if (op !== 'value' && (extra !== undefined || !/^\d\d$/.test(who) ||
      !await matches(access, 'ACCESS_SHA256'))) return reply(403);
  if (op === 'events' && who === '00') {
    const { list, cursor } = await store.list({ prefix: 'r', noSync: false, limit: 1000 });
    return cursor ? reply(409) : reply(200, JSON.stringify(list.sort()));
  }
  if (op === 'start' && who === '00' && trial(epoch)) {
    await store.put('s!' + epoch + '!active', '1');
    return reply(200);
  }

  // /value carries no policy headers. One immutable activation per serial
  // trial and a strong listing bind it to the admitted winner.
  let id = epoch;
  const began = Date.now();
  if (op === 'value' || op === 'prime') {
    const { list, cursor } = await store.list({ prefix: 's', noSync: false, limit: 100 });
    if (cursor || !list.length || list.some(k => !/^s!\d{4}!active$/.test(k) || !trial(k.slice(2, 6)))) return reply(409);
    id = list.sort().at(-1).slice(2, 6);
    if (op === 'prime') return reply(id === epoch ? 200 : 409);
  }
  const t = trial(id);
  if (!t) return reply(403);
  const { mode, budget, diagnostic } = t;
  const event = (name, elapsed = 0) => log.push(['r', id, name, who || 'xx', env('FASTLY_POP') || 'local',
    Date.now(), elapsed, crypto.randomUUID()].join('!'));
  const mark = name => {
    const start = Date.now();
    const body = CoreCache.insert('fcq02-' + id + '-' + name, { maxAge: 30000 });
    body.append('1');
    body.close();
    event(name + '-write', Date.now() - start);
  };
  const visible = name => {
    const entry = CoreCache.lookup('fcq02-' + id + '-' + name);
    if (!entry) return false;
    try { return entry.state().usable(); } finally { entry.close(); }
  };
  async function wait(name, limit) {
    const start = Date.now();
    do {
      if (visible(name)) {
        event(name + '-seen', Date.now() - start);
        return true;
      }
      await sleep(5);
    } while (Date.now() - start < limit);
    return false;
  }
  if (op === 'held' && who === '00') return reply(await wait('held', 850) ? 200 : 503);
  if (op === 'dropped' && who === '00' && mode === 'slow' && visible('held')) {
    mark('drops');
    return reply(200);
  }
  if (op === 'pending' && diagnostic && who === '01' && ['prompt', 'revoke'].includes(mode)
      && visible('held') && !visible('pending')) {
    if (mode === 'revoke') mark('revoked');
    mark('pending');
    return reply(200);
  }
  if (op === 'value') {
    event('value', Date.now() - began);
    if (['prompt', 'slow', 'revoke'].includes(mode)) {
      mark('held');
      if (mode === 'slow') {
        await sleep(700);
        if (!await wait('drops', 120)) return reply(503);
      } else {
        if (mode === 'prompt') await sleep(40);
        if (diagnostic && !await wait('pending', 350)) return reply(503);
      }
      event('released');
    }
    if (mode === 'interrupt' && !visible('interrupted')) {
      mark('interrupted');
      await sleep(budget + 200);
    }
    return reply(200, content(t));
  }
  if (!['current', 'verify'].includes(op)) return reply(403);
  event(op);
  if (mode === 'skip' && op === 'current' && +who < 2) await sleep(budget - 200);
  if (op === 'verify') {
    if (mode === 'cancel' && who === '00') return reply(403);
    if (mode === 'revoke' && who === '01') {
      if (!visible('revoked')) return reply(503);
      event('denied');
      return reply(403);
    }
  }
  return reply(200, '', { 'x-winner': key(t), 'x-cache-mode': 'enabled',
    'x-wait-policy': optional(t, who) ? 'optional' : 'required' });
}

addEventListener('fetch', event => {
  const store = new KVStore('receipts');
  const log = [];
  const response = serve(event.request, store, log).catch(() => reply(503));
  event.respondWith(response);
  event.waitUntil(response.then(async () => {
    await sleep(1);
    await Promise.all(log.map(k => store.put(k, '1')));
  }));
});

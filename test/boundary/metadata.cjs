'use strict';
const assert = require('node:assert/strict');
const check = require('./host.cjs');
const start = 'start select acquire state';
const hit = start + ' get_age_ns get_max_age_ns get_hits get_stale_while_revalidate_ns get_user_metadata length body readerClose close';
const record = Buffer.from('v1:r1:' + 'x'.repeat(248) + 'é');
assert.equal(record.length, 256);

exports.controlled = function controlled(bytes, guest, ticks, cases) {
  function run(name, body, events, options) {
    const row = check(bytes, { name, guest, ticks, body, events,
      freshness: { get_age_ns: 0n, get_max_age_ns: 30000000000n, get_hits: 0n,
        get_stale_while_revalidate_ns: 120000000000n }, ...options });
    cases.push({ name, guest, body: row.body, events: row.events });
  }
  const insert = start + ' insert write publish close';
  run('exact write', 'filled', insert, { record, swr: 120000000000n });
  run('zero window', 'filled', insert, { path: '/zero', record, swr: 0n });
  for (const reason of ['oversize', 'revision', 'empty', 'delimiter', 'large', 'fraction']) {
    run('reject ' + reason, 'metadata:not-written', start + ' cancel close', { path: '/' + reason });
  }
  run('uncertain insert', 'insert:unknown', start + ' insert close', { record, swr: 120000000000n, fail: 'insert' });

  function read(name, data, body = 'text-only', status = 0, size) {
    run(name, body, hit, { hit: true, metadata: { bytes: Buffer.from(data), status, size } });
  }
  read('exact read', record, 'matched');
  read('absent', record, 'text-only', 10);
  read('empty', '');
  read('unsupported', record, 'text-only', 5);
  read('buffer too small', record, 'text-only', 4, 257);
  read('oversized success', record, 'text-only', 0, 257);
  read('length overflow', record, 'text-only', 0, 0xffffffff);
  read('unknown version', 'v2:r1:unknown');
  read('wrong revision', 'v1:r2:other');
  read('different validator', 'v1:r1:other', 'mismatch');
  read('extra field', 'v1:r1:a:b');
  read('missing validator', 'v1:r1:');
  read('missing revision', 'v1::x');
  read('embedded NUL', 'v1:r1:a\0b');
  read('control', 'v1:r1:a\nb');
  for (const [name, tail] of Object.entries({
    truncated: [0xc3], overlong: [0xc0, 0xaf], surrogate: [0xed, 0xa0, 0x80],
    continuation: [0xe2, 0x28, 0xa1], overflow: [0xf4, 0x90, 0x80, 0x80]
  })) read(name, Buffer.concat([Buffer.from('v1:r1:'), Buffer.from(tail)]));
};

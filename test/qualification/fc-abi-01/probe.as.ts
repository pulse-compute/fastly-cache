// Disposable Compute guest. No package lowerer, provider changes or external backend.
@external("fastly_abi", "init") declare function init(version: u64): i32
@external("fastly_http_req", "body_downstream_get") declare function downstream(r: usize, b: usize): i32
@external("fastly_http_req", "header_value_get") declare function header(r: i32, k: usize, n: i32, buf: usize, size: i32, out: usize): i32
@external("fastly_http_resp", "new") declare function response(out: usize): i32
@external("fastly_http_resp", "header_append") declare function append(r: i32, k: usize, n: i32, v: usize, m: i32): i32
@external("fastly_http_resp", "send_downstream") declare function send(r: i32, b: i32, stream: i32): i32
@external("fastly_http_body", "new") declare function body(out: usize): i32
@external("fastly_http_body", "write") declare function write(h: i32, p: usize, n: i32, end: i32, out: usize): i32
@external("fastly_http_body", "read") declare function read(h: i32, p: usize, n: i32, out: usize): i32
@external("fastly_http_body", "close") declare function finish(h: i32): i32
@external("fastly_http_body", "abandon") declare function abandon(h: i32): i32
@external("fastly_async_io", "select") declare function select(p: usize, n: i32, ms: i32, index: usize): i32
@external("fastly_cache", "transaction_lookup_async") declare function lookup(key: usize, len: i32, mask: i32, opts: usize, out: usize): i32
@external("fastly_cache", "cache_busy_handle_wait") declare function acquire(busy: i32, out: usize): i32
@external("fastly_cache", "close_busy") declare function dropBusy(busy: i32): i32
@external("fastly_cache", "close") declare function close(h: i32): i32
@external("fastly_cache", "get_state") declare function state(h: i32, out: usize): i32
@external("fastly_cache", "get_body") declare function getBody(h: i32, mask: i32, opts: usize, out: usize): i32
@external("fastly_cache", "transaction_insert") declare function insert(h: i32, mask: i32, opts: usize, out: usize): i32
@external("fastly_cache", "transaction_cancel") declare function cancel(h: i32): i32
@external("fastly_cache", "get_age_ns") declare function age(h: i32, out: usize): i32
@external("fastly_cache", "get_max_age_ns") declare function maxAge(h: i32, out: usize): i32
@external("fastly_cache", "get_hits") declare function hits(h: i32, out: usize): i32
@external("fastly_cache", "get_stale_while_revalidate_ns") declare function staleWindow(h: i32, out: usize): i32
@external("fastly_cache", "get_user_metadata") declare function metadata(h: i32, buf: usize, size: i32, out: usize): i32
@external("fastly_cache", "transaction_update") declare function update(h: i32, mask: i32, opts: usize): i32

const scratch = changetype<usize>(new ArrayBuffer(512))
const out = scratch + 128
const buf = scratch + 160
const second: u64 = 1000000000
const found = 1, usable = 2, stale = 4, owner = 8
const seed = "v1:r1", renewed = "v1:r1:renewed", payload = "Featured"
function bytes(s: string): usize { return changetype<usize>(String.UTF8.encode(s)) }
function check(rc: i32): void { if (rc != 0) unreachable() }

function open(key: string): i32 {
  check(lookup(bytes(key), key.length, 0, scratch, out))
  const busy = load<i32>(out)
  if (select(out, 1, 1000, out+4) != 0 || load<i32>(out+4) != 0) {
    check(dropBusy(busy))
    unreachable()
  }
  check(acquire(busy, out))
  return load<i32>(out)
}

// Carry unsigned measurements as decimal strings across JSON, including zero.
function measurement(rc: i32): string {
  return "[" + rc.toString() + (rc == 0 ? ',"' + load<u64>(out).toString() + '"' : "") + "]"
}
function inspect(h: i32, bits: i32): string {
  return '{"state":' + bits.toString() +
    ',"get_age_ns":' + measurement(age(h, out)) +
    ',"get_max_age_ns":' + measurement(maxAge(h, out)) +
    ',"get_hits":' + measurement(hits(h, out)) +
    ',"get_stale_while_revalidate_ns":' + measurement(staleWindow(h, out))
}

function options(expired: bool, refresh: bool): i32 {
  const record = refresh ? renewed : seed
  memory.fill(scratch, 0, 128)
  store<u64>(scratch, expired ? second : 60 * second)
  store<u64>(scratch + 24, expired ? 2 * second : 0)
  store<u64>(scratch + 32, expired || refresh ? 120 * second : 0)
  store<u64>(scratch + 48, payload.length)
  store<usize>(scratch + 56, bytes(record))
  store<u32>(scratch + 60, record.length)
  return 8 | 16 | 128 | (refresh ? 0 : 64) // initial age, SWR, metadata, insert length
}
function put(h: i32, expired: bool): void {
  check(insert(h, options(expired, false), scratch, out))
  const writer = load<i32>(out)
  if (write(writer, bytes(payload), payload.length, 0, out) != 0 || load<i32>(out) != payload.length) {
    check(abandon(writer))
    unreachable()
  }
  check(finish(writer))
}
function verifyBody(h: i32): void {
  check(getBody(h, 0, scratch, out))
  const reader = load<i32>(out)
  let n = 0
  for (let i = 0; i <= payload.length; i++) {
    check(read(reader, buf + n, 32 - n, out))
    if (load<i32>(out) == 0) break
    n += load<i32>(out)
    if (n > payload.length) unreachable()
  }
  check(finish(reader))
  if (n != payload.length || String.UTF8.decodeUnsafe(buf, n) != payload) unreachable()
}
function visit(key: string, action: string): string {
  const h = open(key)
  check(state(h, out))
  const bits = load<i32>(out)
  let row = inspect(h, bits)
  const status = metadata(h, buf, 256, out)
  let record = ""
  if (status == 0) {
    const n = load<u32>(out)
    if (n > 256) unreachable()
    record = String.UTF8.decodeUnsafe(buf, n)
    if (record != seed && record != renewed) unreachable()
  }
  row += ',"get_user_metadata":[' + status.toString() + (status == 0 ? ',"' + record + '"' : "") + "]"
  if ((bits & owner) != 0) {
    if ((action == "fill" || action == "expire") && (bits & found) == 0) {
      put(h, action == "expire")
      row += ',"inserted":true'
    } else if (action == "refresh" && (bits & (found | stale)) == (found | stale)
               && status == 0 && record == seed) {
      const rc = update(h, options(false, true), scratch)
      row += ',"transaction_update":[' + rc.toString() + ']'
    } else {
      check(cancel(h))
      row += ',"cancelled":true'
    }
  } else if ((bits & (found | usable | stale)) == (found | usable)) {
    verifyBody(h)
    row += ',"body":"Featured"'
  }
  check(close(h))
  return row + "}"
}

export function _start(): void {
  check(init(1))
  check(downstream(out, out+4))
  const req = load<i32>(out)
  let result = "{}"
  if (header(req, bytes("x-abi-run"), 9, buf, 32, out) == 0 && load<i32>(out) == 32) {
    const nonce = String.UTF8.decodeUnsafe(buf, 32)
    if (nonce.length != 32) unreachable()
    for (let i = 0; i < 32; i++) {
      if ("0123456789abcdef".indexOf(nonce.charAt(i)) < 0) unreachable()
    }
    const key = "fc-abi-01:" + nonce
    result = '{"miss":' + visit(key, "fill") + ',"fresh":' + visit(key, "read") +
      ',"seed":' + visit(key + ":expired", "expire") +
      ',"expired":' + visit(key + ":expired", "refresh") +
      ',"after":' + visit(key + ":expired", "read") + '}'
  }
  check(response(out))
  const r = load<i32>(out)
  check(append(r, bytes("cache-control"), 13, bytes("private, no-store"), 17))
  check(body(out))
  const b = load<i32>(out)
  const data = String.UTF8.encode(result)
  check(write(b, changetype<usize>(data), data.byteLength, 0, out))
  if (load<i32>(out) != data.byteLength) unreachable()
  check(send(r, b, 0))
}

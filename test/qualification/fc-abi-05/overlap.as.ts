@external("fastly_abi", "init") declare function init(version: u64): i32
@external("fastly_http_req", "body_downstream_get") declare function downstream(r: usize, b: usize): i32
@external("fastly_http_req", "header_value_get") declare function header(r: i32, k: usize, n: i32, buf: usize, size: i32, out: usize): i32
@external("fastly_http_resp", "new") declare function response(out: usize): i32
@external("fastly_http_resp", "header_append") declare function append(r: i32, k: usize, n: i32, v: usize, m: i32): i32
@external("fastly_http_resp", "send_downstream") declare function send(r: i32, b: i32, stream: i32): i32
@external("fastly_http_body", "new") declare function body(out: usize): i32
@external("fastly_http_body", "write") declare function write(h: i32, p: usize, n: i32, end: i32, out: usize): i32
import * as owner from "./owner"
import * as follower from "./follower"

function check(status: i32): void { if (status != 0) unreachable() }
function encode(value: string): usize { return changetype<usize>(String.UTF8.encode(value)) }

function trial(id: string, scenario: string): string {
  const key = "test:global:" + id + ":public:" + scenario + ":r1:v1:utf8"
  owner.begin(key, "seed")
  const seed = owner.end(key)
  const state = owner.begin(key, scenario)
  let peer = "null"
  if (scenario == "race" && state == "revalidate") {
    // Wait for an independent same-key transaction while the owner is live.
    follower.begin(key, "peer")
    peer = follower.end(key)
  }
  const result = owner.end(key)
  owner.begin(key, "verify")
  const verify = owner.end(key)
  return '{"scenario":"' + scenario + '","seed":' + seed + ',"owner":' + result +
    ',"peer":' + peer + ',"verify":' + verify + '}'
}

export function _start(): void {
  check(init(1))
  const scratch = new ArrayBuffer(80), p = changetype<usize>(scratch)
  check(downstream(p, p+4))
  const req = load<i32>(p)
  let result = "ready-overlap"
  if (header(req, encode("x-abi-run"), 9, p+16, 32, p) == 0 && load<i32>(p) == 32) {
    const id = String.UTF8.decodeUnsafe(p+16, 32)
    if (id.length != 32) unreachable()
    for (let i = 0; i < 32; i++) if ("0123456789abcdef".indexOf(id.charAt(i)) < 0) unreachable()
    result = "[" + trial(id, "race") + "," + trial(id, "revoke") + "," +
      trial(id, "cancel") + "," + trial(id, "fault") + "]"
  }
  check(response(p))
  const r = load<i32>(p)
  check(append(r, encode("cache-control"), 13, encode("private, no-store"), 17))
  check(body(p))
  const b = load<i32>(p)
  check(write(b, encode(result), result.length, 0, p))
  if (load<i32>(p) != result.length) unreachable()
  check(send(r, b, 0))
}

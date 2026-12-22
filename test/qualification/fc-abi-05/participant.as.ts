// Test carrier around the four unmodified installed runtime contributions.
// Each participant has its own pending transaction, claim and observations.
@external("fastly_async_io", "select") declare function select(p: usize, n: i32, ms: i32, index: usize): i32
@external("fastly_http_body", "write") declare function writeBody(h: i32, p: usize, n: i32, end: i32, out: usize): i32
@external("fastly_http_body", "read") declare function fastly_http_body_read(h: i32, p: usize, n: i32, out: usize): i32
@external("fastly_http_body", "close") declare function closeBody(h: i32): i32
@external("fastly_http_body", "abandon") declare function pulseBodyAbandon(h: i32): i32

class PulseResult {
  status: string
  fields: Map<string,string> = new Map<string,string>()
  constructor(status: string) { this.status = status }
  text(name: string, value: string): PulseResult { this.fields.set(name, value); return this }
  get(name: string): string { return this.fields.has(name) ? this.fields.get(name) : "" }
}
let ref: string = "", bound: string = ""
let permission: bool = true
let scenario: string = ""
let live: i32 = 0, closes: i32 = 0, state: i32 = -1, updates: i32 = 0, writes: i32 = 0
let cancels: i32 = 0, inserts: i32 = 0, reads: i32 = 0, busy: i32 = 0, updateStatus: i32 = -1
let cleanup: bool = false
function pulseReturningCleanup(status: i32): i32 { if (status != 0) cleanup = true; return status }
function pulseReturningActive(): bool { return true }
function pulseReturningHold(key: string): string {
  if (ref.length) unreachable()
  bound = key
  ref = String.fromCharCode(60, 62)
  return ref
}
function pulseReturningTake(key: string, claim: string): bool {
  if (!ref.length || bound != key || changetype<usize>(ref) != changetype<usize>(claim)) return false
  ref = ""
  return true
}
function pulseReturningWait(pending: i32): string {
  const scratch = new ArrayBuffer(8), p = changetype<usize>(scratch)
  store<i32>(p, pending)
  busy++
  // Change the synthetic authority snapshot while the lookup is outstanding.
  if (scenario == "revoke") permission = false
  if (select(p, 1, 1000, p+4) != 0) return "error"
  return load<i32>(p+4) == 0 ? "ready" : "timeout"
}
function __fastly_cache_lookup_cache_busy_handle_wait(p: i32, out: usize): i32 {
  const rc = hostWait(p, out)
  busy--
  if (!rc) live++
  return rc
}
function __fastly_cache_lookup_close_busy(p: i32): i32 {
  const rc = hostDrop(p)
  if (!rc) busy--
  return rc
}
function __fastly_cache_lookup_get_state(h: i32, out: usize): i32 {
  const rc = hostState(h, out)
  if (!rc) state = load<i32>(out)
  return rc
}
function __fastly_cache_lookup_transaction_cancel(h: i32): i32 {
  cancels++
  return hostCancel(h)
}
function __fastly_cache_lookup_close(h: i32): i32 {
  const rc = hostClose(h)
  if (!rc) { live--; closes++ }
  return rc
}
function __fastly_cache_lookup_get_body(h: i32, m: i32, ptr: usize, out: usize): i32 {
  const rc = hostBody(h, m, ptr, out)
  if (!rc) { live++; reads++ }
  return rc
}
function __fastly_cache_fill(h: i32, mask: i32, p: usize, out: usize): i32 {
  inserts++
  // Fixture-only initial age makes this one-second seed immediately stale.
  store<u64>(p+24, 2000000000)
  const rc = hostInsert(h, mask | 8, p, out)
  if (!rc) live++
  return rc
}
function fastly_http_body_write(h: i32, p: usize, n: i32, end: i32, out: usize): i32 {
  writes++
  return writeBody(h, p, n, end, out)
}
function pulseBodyClose(h: i32): i32 {
  const rc = closeBody(h)
  if (!rc) live--
  return rc
}
function __fastly_cache_refresh(h: i32, mask: i32, p: usize): i32 {
  updates++
  updateStatus = hostUpdate(h, mask, p)
  // Mask a real acknowledgement only after dispatch.
  return scenario == "fault" ? 1 : updateStatus
}

// RUNTIMES

let result: PulseResult = new PulseResult("none")
export function begin(key: string, action: string): string {
  if (held != -1 || busy || live || cleanup) unreachable()
  attempted = false
  heldRevision = ""; heldValidator = ""; ref = ""; permission = true
  scenario = action
  state = -1; closes = 0; updates = 0; inserts = 0; writes = 0; reads = 0; cancels = 0; updateStatus = -1
  result = __fastly_cache_lookup_run(key)
  return result.status
}
export function end(key: string): string {
  const before = result.status
  let after = before
  if (before == "miss" && scenario == "seed") {
    after = __fastly_cache_fill_run(key, result.get("claim"), "Featured", 1, "r1", "original", 120).status
  } else if (before == "revalidate" && (scenario == "race" || scenario == "fault" || scenario == "revoke")) {
    const r = __fastly_cache_refresh_run(key, result.get("claim"), 60, "r1", "original", 30, permission)
    after = r.status == "error" ? r.get("code") + "-" + r.get("outcome") : r.status
  } else if (before == "revalidate" || before == "miss") {
    after = __fastly_cache_cancel_run(key, result.get("claim")).status
  }
  __fastly_cache_lookup_dispose()
  if (held != -1 || busy || live || cleanup) unreachable()
  const matched = result.get("revision") == "r1" && result.get("validator") == "original"
  const same = result.get("text") == "Featured"
  return '{"state":' + state.toString() + ',"before":"' + before + '","after":"' + after +
    '","matched":' + matched.toString() + ',"same":' + same.toString() +
    ',"age":"' + result.get("ageNs") + '","max":"' + result.get("maxAgeNs") +
    '","swr":"' + result.get("staleWhileRevalidateNs") + '","updates":' + updates.toString() +
    ',"ack":' + updateStatus.toString() + ',"inserts":' + inserts.toString() + ',"writes":' + writes.toString() +
    ',"reads":' + reads.toString() + ',"cancels":' + cancels.toString() + ',"closed":' + closes.toString() +
    ',"outstanding":' + (busy + live).toString() + '}'
}

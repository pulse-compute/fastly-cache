// One lifetime per participant. The host adapter asserts clean teardown before reuse.
@external("wasi_snapshot_preview1", "clock_time_get") declare function clock(id: i32, precision: i64, out: usize): i32
@external("fastly_compute_runtime", "get_vcpu_ms") declare function cpu(out: usize): i32
const timeSlot = new ArrayBuffer(8)
function now(): u64 {
  if (clock(1, 1, changetype<usize>(timeSlot))) unreachable()
  return load<u64>(changetype<usize>(timeSlot))
}
function ticks(): i64 {
  if (cpu(changetype<usize>(timeSlot))) return -1
  return load<i64>(changetype<usize>(timeSlot))
}
let start: u64, first: i64, calls: i32, ok: i32, volume: i32, cap: i32
let result = new PulseResult("none")
export function begin(key: string, action: string, ms: i32): string {
  if (held != -1 || busy || live || cleanup || ref.length) unreachable()
  attempted = false
  // RESET
  scenario = action
  cap = ms
  calls = ok = volume = 0
  state = -1
  closes = updates = inserts = writes = reads = cancels = 0
  first = ticks()
  start = now()
  result = __fastly_cache_lookup_run(key)
  return result.status
}
export function finish(key: string): string {
  const before = result.status
  let after = before
  const revision = key.split(":")[5]
  const text = revision == "r2" ? "Replaced" : "Featured"
  if (before == "miss" || before == "revalidate") {
    if (scenario == "deny" || scenario == "change" || scenario == "peer" || scenario == "verify") {
      after = __fastly_cache_cancel_run(key, result.get("claim")).status
    } else if (before == "miss") {
      const ttl = scenario == "seed" ? 1 : 60
      after = __fastly_cache_fill_run(key, result.get("claim"), text, ttl, revision, "original", 120).status
    } // UPDATE
  }
  __fastly_cache_lookup_dispose()
  if (held != -1 || busy || live || cleanup || ref.length) unreachable()
  const elapsed = now() - start
  const last = ticks()
  if (before == "hit" && result.get("text") != text) unreachable()
  const proof = result.get("revision") == revision && result.get("validator") == "original"
  const masked = result.get("hits") == "" && result.get("maxAgeNs") == "" &&
    result.get("ageNs") == "" && result.get("staleWhileRevalidateNs") == "" && result.get("revision") == ""
  return '["' + before + '","' + after + '",' + state.toString() + ',' + elapsed.toString() + ',' +
    (first < 0 || last < 0 ? -1 : last-first).toString() + ',' + calls.toString() + ',' + ok.toString() +
    ',' + volume.toString() + ',' + inserts.toString() + ',' + updates.toString() + ',' + cancels.toString() +
    ',' + reads.toString() + ',' + closes.toString() + ',' + (proof ? "1" : masked ? "0" : "-1") + ']'
}

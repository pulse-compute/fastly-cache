// Only the refresh-capable lookup can retain a proof. The carrier also
// binds the exact claim reference to the original key and consumes it once.
function __fastly_cache_refresh_dispose(): void {}
function declineRefresh(h: i32, result: PulseResult): PulseResult {
  return releaseClaim(h) == 0 ? result : failure("cancel", "unknown")
}
function __fastly_cache_refresh_run(key: string, claim: string, ttl: f64, revision: string,
    validator: string, swr: f64, permitted: bool): PulseResult {
  const h = takeClaim(key, claim)
  if (h == -1) return failure("claim")
  if (!heldRevision.length || !heldValidator.length) return declineRefresh(h, failure("claim"))
  if (!permitted || revision != heldRevision || validator != heldValidator ||
      ttl < 1 || ttl > 300 || ttl != Math.floor(ttl) ||
      swr < 0 || swr > 300 || swr != Math.floor(swr)) {
    return declineRefresh(h, new PulseResult("ineligible"))
  }

  // Re-emit the validated v1 record. Reset initial age and replace SWR.
  // No length bit, body handle or insert fallback on this path.
  const record = String.UTF8.encode("v1:" + heldRevision + ":" + heldValidator)
  const config = new ArrayBuffer(128), ptr = changetype<usize>(config)
  store<u64>(ptr, u64(ttl) * 1000000000)
  store<u64>(ptr+24, 0)
  store<u64>(ptr+32, u64(swr) * 1000000000)
  store<usize>(ptr+56, changetype<usize>(record))
  store<u32>(ptr+60, record.byteLength)
  if (!pulseReturningActive()) return declineRefresh(h, failure("budget"))
  const status = __fastly_cache_refresh(h, 8 | 16 | 128, ptr)
  const closed = pulseReturningCleanup(__fastly_cache_lookup_close(h))
  if (status != 0) return failure("update", "unknown")
  return closed == 0 ? new PulseResult("refreshed") : failure("close", "committed")
}

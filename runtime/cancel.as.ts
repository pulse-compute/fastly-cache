// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
function __fastly_cache_cancel_dispose(): void {}
function __fastly_cache_cancel_run(key: string, claim: string): PulseResult {
  const h = takeClaim(key, claim)
  if (h == -1) return failure("claim")
  return releaseClaim(h) == 0 ? new PulseResult("cancelled") : failure("cancel", "unknown")
}

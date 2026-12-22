// This module is selected only for lookupForRefresh and lookupRequiredForRefresh.
let heldRevision: string = ""
let heldValidator: string = ""

function transferOwner(h: i32, key: string, found: Freshness): PulseResult {
  if (!found.revision.length || !found.validator.length) {
    return releaseClaim(h) == 0 ? bypass("unavailable") : failure("cancel", "unknown")
  }
  const claim = pulseReturningHold(key)
  if (!claim.length) {
    releaseClaim(h)
    return failure("budget")
  }
  heldRevision = found.revision
  heldValidator = found.validator
  held = h
  return found.attach(new PulseResult("revalidate").text("claim", claim))
}

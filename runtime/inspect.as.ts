// Only selected by inspect and inspectRequired. The state bits alone decide
// ownership and delivery. Ignore the output slot whenever a getter fails.
class Freshness {
  age: u64 = 0
  maximum: u64 = 0
  hasAge: bool = false
  hasMaximum: bool = false
  hits: string = ""
  staleWindow: string = ""

  read(h: i32, out: usize): void {
    if (pulseReturningActive() && __fastly_cache_lookup_get_age_ns(h, out) == 0) {
      this.age = load<u64>(out)
      this.hasAge = true
    }
    if (pulseReturningActive() && __fastly_cache_lookup_get_max_age_ns(h, out) == 0) {
      this.maximum = load<u64>(out)
      this.hasMaximum = true
    }
    if (pulseReturningActive() && __fastly_cache_lookup_get_hits(h, out) == 0) {
      this.hits = load<u64>(out).toString()
    }
    if (pulseReturningActive() && __fastly_cache_lookup_get_stale_while_revalidate_ns(h, out) == 0) {
      this.staleWindow = load<u64>(out).toString()
    }
  }

  attach(result: PulseResult): PulseResult {
    if (result.status != "hit") return result
    const remaining: u64 = this.maximum > this.age ? this.maximum - this.age : 0
    return result.text("ageNs", this.hasAge ? this.age.toString() : "")
      .text("maxAgeNs", this.hasMaximum ? this.maximum.toString() : "")
      .text("remainingNs", this.hasAge && this.hasMaximum ? remaining.toString() : "")
      .text("hits", this.hits)
      .text("staleWhileRevalidateNs", this.staleWindow)
  }
}

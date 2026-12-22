// Only selected by inspect and inspectRequired. The state bits alone decide
// ownership and delivery. Ignore the output slot whenever a getter fails.
class Freshness {
  age: u64 = 0
  maximum: u64 = 0
  hasAge: bool = false
  hasMaximum: bool = false
  hits: string = ""
  staleWindow: string = ""

  revision: string = ""
  validator: string = ""

  read(h: i32, out: usize, key: string): void {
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
    if (!pulseReturningActive()) return
    const record = new Uint8Array(256)
    store<i32>(out, 0)
    if (__fastly_cache_lookup_get_user_metadata(h, record.dataStart, record.length, out) != 0) return
    const size = load<i32>(out)
    if (!validReadRecord(key, record, size)) return
    this.revision = key.split(":")[5]
    const offset = 4 + this.revision.length
    this.validator = String.UTF8.decodeUnsafe(record.dataStart + offset, size - offset, false)
  }

  attach(result: PulseResult): PulseResult {
    if (result.status != "hit") return result
    const remaining: u64 = this.maximum > this.age ? this.maximum - this.age : 0
    return result.text("ageNs", this.hasAge ? this.age.toString() : "")
      .text("maxAgeNs", this.hasMaximum ? this.maximum.toString() : "")
      .text("remainingNs", this.hasAge && this.hasMaximum ? remaining.toString() : "")
      .text("hits", this.hits)
      .text("staleWhileRevalidateNs", this.staleWindow)
      .text("revision", this.revision)
      .text("validator", this.validator)
  }
}

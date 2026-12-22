// One codec for reads and inserts. Each contribution gets its own symbol.
// The validated lookup key always has eight segments. Segment six is the
// immutable revision for metadata-bearing entries.
function validRecord(key: string, bytes: Uint8Array, size: i32): bool {
  if (size <= 0 || size > 256 || size > bytes.length) return false
  const prefix = "v1:" + key.split(":")[5] + ":"
  if (size <= prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] != prefix.charCodeAt(i)) return false
  }
  // A single opaque validator token. Reject malformed UTF-8 before decoding,
  // including overlong encodings, surrogates and out-of-range scalars.
  for (let i = prefix.length; i < size;) {
    const c = bytes[i++]
    if (c <= 32 || c == 58 || c == 127) return false
    if (c < 128) continue
    if (c < 194 || c > 244) return false
    const tail = c < 224 ? 1 : c < 240 ? 2 : 3
    if (i + tail > size || c == 224 && bytes[i] < 160 || c == 237 && bytes[i] >= 160 ||
        c == 240 && bytes[i] < 144 || c == 244 && bytes[i] >= 144) return false
    for (let j = 0; j < tail; j++) if ((bytes[i++] & 192) != 128) return false
  }
  return true
}

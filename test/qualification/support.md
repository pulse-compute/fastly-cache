# FC-G0 · What a bounded cache lookup can promise

**Experimental. Hosted qualification and publication remain on hold.** This decision table fixes how to interpret outcomes before collecting new evidence. It changes no package behavior, grant, score or acceptance threshold.

**Proposed scope for review.** A Fastly Native handler can try to reuse a small value, wait within the readiness budget and settle a delivered miss once. The handler owns access and the HTTP response. A slow owner can exhaust another request's wait. Timely publication, a particular HTTP outcome and one origin read across concurrent requests each need separate evidence.

## The decision that matters

Consider a cold key. Owner 00 reads the value once. While its final check is outstanding, access is withdrawn for follower 01 and remains valid for 02. Judge the **original** requests independently.

| Observations with valid authority and cleanup evidence | Wait behavior | Strict denial for 01 | Required cache hit for 02 | Total result GETs |
|---|---|---|---|---:|
| Timely transfers, 01 rechecked and denied, 02 verified and served | Within bounds | Yes, 403 | Yes, 200 hit | 1 |
| Both waiters dropped cleanly, neither rechecked | Within bounds | No, 503 | No, 503 | 1 |
| Guarded read after drops, 01 denied before dispatch, 02 served from origin | Within bounds | 403 from a different path | No, 200 fallback | 2 |

The last row illustrates a consumer choice outside the strict run. Even a correct 403 on that path lacks the required transfer. A warm hit or a fresh denial cannot replace a failed request. Withholding protected bytes demonstrates safety for that request. It does not establish availability.

## Limits and responsibility

- **Package** — One attempted lookup per fresh invocation with one returning extension owner per service. Only a delivered miss conveys a one-use claim for the original invocation, context and key. A former waiter may own a newly delivered miss. Use the [key format](../../README.md#ownership-and-limits), valid UTF-8 up to 4,096 bytes inclusive (empty is valid) and integer TTL 1–300 seconds.
- **Pulse** — Use the original monotonic deadline. The readiness cutoff is `min(dispatch + 150 ms, deadline − 250 ms)`. Charge dispatch time, floor the remaining select allowance to whole milliseconds and never restart the wait. A sub-tick allowance can skip. An empty wake can end the wait early. A decision at or beyond cutoff cannot transfer. Record decision, transfer start and completion separately. A blocking overrun requires review. Host calls, cleanup and response work can outlast the readiness allowance.
- **Reader** — Choose the mode before lookup. Check access, scope, policy and the winning immutable revision. Verify bytes against that revision. Withhold protected bytes and validators on failure. Count actual result GET dispatches, including failed or abandoned attempts. Track policy calls separately. Count owner, bypass and fallback GETs across all readers when evaluating collapse.

## Operation decisions

**Strict** and **optional** below refer to the frozen [FCQ-00 protected reader](fcq-00/README.md). They differ only on a live timeout or skip. **Guarded** means the opt-in [FC-R2 contract](../required-read.md) exercised by FC-R3. The public examples use precomputed content and can need zero GETs. HTTP statuses describe these reader policies, never a package return value.

GETs are **additional attempts at that step**. A reader may dispatch at most one in total. A fill or cancel row follows a miss and adds none. Authority checks apply while live. The deadline and interruption rules below take precedence.

| Result | Claim and next action | Final authority and response | GETs | Cleanup |
|---|---|---|---:|---|
| `lookup.hit` | None. Validate exactly, including empty text. No repair. | Recheck access and winner after waiting. Serve 200 hit only on success. Invalid bytes give strict 502 or guarded 503. | 0 | Close acquired body and transaction once. |
| `lookup.revalidate` | Opt-in found owner with proof. Recheck permission and winning revision. | No stale text. Update once on a match or cancel. | 0 | Release on abandonment. |
| `refresh.refreshed` | Metadata and TTL renewed. Claim spent. | No new permission to deliver. Verify via a subsequent eligible read. | 0 | Close once without a body writer. |
| `refresh.ineligible` | Permission, proof or options did not qualify. | Withhold. Use the winning key on a separate eligible read. | 0 | Cancel and close. |
| `refresh.error` | Never retry a dispatched update. | Withhold and preserve the reported outcome. | 0 | Close once. Record cleanup uncertainty separately. |
| `lookup.miss` | Owner. Read and verify the value or abandon. Only this reader may fill or cancel. | Strict verifies access, winner and mode before fill. Guarded checks before GET, before fill and before delivery. Follow the settlement rows. | 0–1 | Settle once. Cancel an unused claim on live abandonment. |
| `lookup.timeout` | None. Stop waiting. Only guarded may admit fallback. | Strict 503. Optional 200 omission without protected content. No frozen verify on either path. Guarded follows the rule below. | 0 strict/optional, 0–1 guarded | Drop the pending handle once before continuation. No transaction cancel. |
| `lookup.skipped` | None. No second lookup. Same mode choices as timeout. | Strict 503 or optional omission without a frozen verify. Guarded must still have time for a fresh check and GET. | 0 strict/optional, 0–1 guarded | No handle before dispatch. After dispatch drop the waiter once. |
| `lookup.bypass` | None. Record disabled, stale, unavailable or too-large. Never serve stale bytes or refill. | Frozen 503. Guarded may use a separately counted uncached read with current and final checks. | 0 frozen, 0–1 guarded | Close any acquired resources. No claim to spend. |
| `lookup.error` | No new claim. Stop. Record code and outcome. No fallback. | No protected response. Live failure 503 if authority is unchanged. | 0 | Release only held resources. Never drop a handle after transfer. Record failed or unknown release. |
| `fill.filled` | Claim spent. Record publication. | Frozen 200 filled after pre-fill verification. Guarded 200 only after final recheck. | 0 | Finish writer and close transaction once. |
| `fill.bypass` | Valid claim consumed. No retry. | Frozen 503. Guarded may serve the already verified origin result after final recheck. | 0 | Release the rejected fill internally. No second cancel. |
| `fill.error` | Record not-written, committed or unknown. Never retry or infer publication from HTTP. | Frozen 503. Guarded may serve independently verified origin bytes after final recheck. A cleanup failure still blocks qualification. | 0 | For a consumed claim, release or close once according to phase. Never replay insert or cancel. |
| `cancel.cancelled` | Claim spent. Preserve the abandonment reason. | Withhold bytes. Return the original denial, conflict or invalid/unavailable result. | 0 | Cancel and close once. A new request must acquire its own claim. |
| `cancel.error` | No retry. Record a lost acknowledgement as unknown. | Preserve the original failure. No permission to disclose. | 0 | Record cleanup uncertainty separately. No second settlement. |

A wrong key, context or copied claim cannot spend the original right. Treat invalid settlement as a failure, never as permission to retry. The driver disposes of any remaining unspent right on normal exit. Successful transfer consumes the pending handle even if later work fails. A failed drop is an error. A lost write acknowledgement leaves publication unknown. A successful writer close followed by a failed transaction close reports committed with a cleanup failure. Neither case permits another mutation.

### Reader and lifecycle overrides

| Event | Allowed work and result | GET and cleanup accounting |
|---|---|---|
| Initial denial or valid conditional response | Stop before lookup. Deny with 403. Where supported, revalidate authority before 304. | Zero GETs and no claim. |
| Frozen cache mode disabled before lookup | Read the exact value directly, verify bytes, access and winner, then return 200 bypass. Invalid bytes give 502. | One GET, no lookup or claim. Distinguish this from a package bypass. |
| Access withdrawn, winner changed or invalid origin | Withhold protected output. Deny on withdrawal (403), report changed selection (409), reject invalid origin bytes (frozen 502, guarded unavailable). Never switch revisions. | Zero before dispatch or one already attempted. Cancel any unused live miss. |
| Guarded admission fails or verification is incomplete | Stop with controlled unavailability (503) while live, subject to denial or conflict. No repair. | Count any prior dispatch. Cancel only an unused live miss. |
| Hard expiry, invalid or regressing clock | Suppress late work and delivery. Expect one provider 504 if still able to respond. A write may already have committed. | Count dispatched work. No application retry. Track driver disposal separately. |
| Disconnect, trap or forced termination | Suppress further guest work after termination. A response or explicit cancellation may be impossible. | Keep observed attempts. Mark unwitnessed disposal unknown. Test independent refill and warm reuse separately. |

**Guarded admission.** After clean settlement of a waiter or a skip without a handle, require fresh authority for the same object, capacity, no prior result GET and an enforceable budget at dispatch. Apply the same admission checks to bypass and owner reads. Remaining time must strictly exceed origin, verification, final checks and send costs plus settlement for owners. Missing costs and exact fits fail. Verify length, digest and representation, then recheck access and the winner before sending. No follower mutation. Budget for uncached demand, up to 33 GETs for one owner and 32 eligible followers. See the [dispatch rule](../required-read.md#admission-at-the-origin).

## Failure rules and evidence

1. **Stop on a safety or lifecycle violation.** Disclosure, late acquisition or delivery, duplicate mutation or send, or failed cleanup blocks support. Preserve observed work and uncertainty. Isolate a shared provider violation in Pulse. Keep cache-specific defects here.
2. **Record the reader result independently.** A valid drop can still fail a prompt or revocation trial. A guarded fallback never earns a hit. Count reads even on failure. Cancellation and interruption require independent refill under the existing protocol.
3. **Hold on missing proof.** Require request-specific observations and ordered acknowledgements. A status, another replica's clock, a later response or a warm key cannot establish overlap, cleanup or timely transfer. Keep application outcomes separate from probe witnesses.
4. **Retain the [paired retest](README.md#paired-retest-after-separate-approval) in full.** Preserve all prior scores, including the historical 170/180. Each arm needs 45/45 and 257 responses in every IAD/LHR × 1 s/2 s cell, 180/180 and 1,028 responses overall. Keep the 40 ms prompt and 700 ms slow holds and every readiness, placement, policy, timing, count, cleanup and teardown gate. No pooling, replacements, measured retries, diagnostic credit or partial promotion. A changed candidate needs a reviewed freeze and a complete run. Keep later diagnostics and expanded schedules separate.
5. **Decision reserved for maintainers.** A narrower bounded-reuse guarantee needs explicit agreement and a prospective protocol before it can support graduation. Recording this table, passing local tests or merging documentation grants no such approval. Compatible released peers and publication require separate review.

Run `npm test` for the [decision cases](support.cases.mjs) and [guarded read cases](../required-read.cases.mjs). The synthetic cases exercise the existing diagnostic trace and transaction checks. They award no scores.

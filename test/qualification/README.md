# RC2-B3 · Hosted timing review

**Keep hosted cache support on hold.** The [original review](https://github.com/pulse-compute/pulse/pull/678) scored **170/180** on the beta.11 external fixture. These ten misses demonstrate no generic Pulse failure. The application lacks wait telemetry, so a late acquisition cannot be ruled out for its unexpected hits. Refer that uncertainty to the provider and qualification owners. Keep the package experimental. No new hosted run was made.

## Reproduce the finding offline

From the package root, provide the extracted, unmodified CACHE-05B evidence directory. The raw archive stays outside the repository.

```sh
node --test test/qualification/review.test.cjs
node test/qualification/review.cjs "$ARCHIVE" > classification.json
```

The second command exits **1** for the preserved hold. Exit **2** means invalid input or a failed consistency check. [The pins](retest.json) restrict the analysis to the exact plan, measurement, identity, helper receipt and verdict. The command includes the original report unchanged and attaches the ten timelines. Use the [pinned upstream verifier](https://github.com/pulse-compute/pulse/tree/6f8784dee95d82631f73441dcff0173cf02362f9/wasm/test/qualification/cache/review) for the full score and rejection controls. The current development release manifest differs from the historical one.

The [earlier DEN control](https://github.com/pulse-compute/pulse/pull/676) verified both budgets at a single POP. CACHE-05B attempts 1 and 2 stopped at IAD readiness with zero scored trials. Attempt 3 completed 1,028 responses with matching placement. It passed all 100 publication/access cases and 70/80 timing cases, including all 32 cancellation and interruption cases.

| Site | Budget | Application timing | Probe timing | Publication/access | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| IAD | 2 s | 7/10 | 7/10 | 25/25 | 39/45 |
| LHR | 2 s | 10/10 | 10/10 | 25/25 | 45/45 |
| IAD | 1 s | 10/10 | 8/10 | 25/25 | 43/45 |
| LHR | 1 s | 9/10 | 9/10 | 25/25 | 43/45 |

## Which clock answers which question?

- **Driver** records launch offsets, elapsed time and the held-owner signal. A burst launched within 2 ms can reach the authorization handler hundreds of milliseconds apart.
- **Origin** records request receipts. A follower's current-policy receipt precedes completion of authorization. The owner's verify receipt precedes insertion and close. The tables below use the first content receipt as zero for origin deltas. Distributed wall clocks and marker visibility limit ordering claims.
- **Guest** records invocation-relative monotonic nanoseconds on the probe only. Compare timestamps within one invocation. Dispatch fixes the cutoff. Readiness is sampled before select. Entry is the final clock sample before select, wake is observed on return, and release follows drop or transfer of the pending handle. Transfer alone conveys no fill right. A decoded miss can yield a claim. Settlement, lookup delivery and response handoff are separate. The owner's insert and close bracket publication work. They cannot timestamp visibility to another invocation.

For these fixtures the cutoff is `min(dispatch + 150 ms, request start + budget − 250 ms)`. The select allowance is the remaining whole milliseconds at entry. Earlier work consumes the allowance. Wake at or after cutoff forbids acquisition. A timed-out handle can finish closing after cutoff. The 25 ms lag limit is a qualification gate. The provider cannot preempt synchronous host work or guarantee a hit, full continuation, network arrival or exact wait duration.

All 464 probe responses have the expected allowance. There were 122 drops, 342 transfers, no late transfers, no reported cleanup failure and no lookup delivery at or past the hard deadline. Peak wake lag was 1.846459 ms. All 464 application timing responses lack guest timestamps. No wait length is imputed from a probe or HTTP duration.

## Four application misses

| Trial | Observation | What remains unresolved |
| --- | --- | --- |
| 3307 · IAD 2 s prompt | Seven timeouts among 11 followers, three omissions and four required 503s. Launch spread 2 ms, current receipt spread 342 ms, owner verify +335 ms. | The expected hits failed. The timeouts permit the selected fallback. Actual overlap, cutoff and publication are unknown. |
| 3337 · IAD 2 s slow | Nine timeouts. Readers 07 and 09 hit with current receipts at +794 and +693 ms. Owner verify +716 ms. | A late arrival can see publication within its own cap. A late transfer would violate the contract. Neither can be established. |
| 3343 · IAD 2 s slow | Nine timeouts. Readers 03 and 08 hit at current offsets +704 and +705 ms. Owner verify +721 ms. | The 700 ms hold starts on the owner path. It does not measure either reader's wait. Same uncertainty as 3337. |
| 7316 · LHR 1 s prompt | The held-owner check returned 503. The application produced one fill and 23 hits. Follower current receipts preceded content receipt by 29–35 ms. | The 503 came from the driver check. The required overlap remains unproven even with all responses correct. |

## Six probe misses

All times below are milliseconds. Guest offsets start at that request's own entry.

| Trial | Observation | Contract assessment |
| --- | --- | --- |
| 3314 · IAD 2 s prompt | Warm 23 entered select at 527.312, woke at 527.321, transferred at 527.339 before cutoff 675.805. Verify began at 528.008 with no completion recorded. Handoff was 504 at 2,000.235. | Expiry during recheck after timely acquisition. The trace cannot identify the delay source. |
| 3428 · IAD 2 s revocation | Revoked 01 was pending, acknowledged, transferred, rechecked and denied 403. Allowed 02 reached current 247 ms earlier, waited 149.100 in select and dropped at dispatch +150.898, returning 503. | The allowed sibling failed the hit requirement. The denial held. Full paired overlap is unconfirmed. |
| 3434 · IAD 2 s revocation | Same denial sequence. Sibling 02 led by 177 ms, spent 150.393 in select and dropped at dispatch +150.855 with 503. | Same sibling and overlap failures. Neither trial showed protected disclosure. |
| 7308 · IAD 1 s prompt | All 11 dropped, five omissions and six 503s. Select spans 146.867–150.344, dispatch to release 149.525–151.879. Owner verify took 468.599, insert through close 0.753. | No pending-to-hit transition. The owner spent substantial time rechecking. The clocks cannot prove which delay determined each drop. |
| 7338 · IAD 1 s slow | Ten drops. Reader 05 reached current +711 after content receipt, entered select at 538.345 and transferred at 552.302 before cutoff 687.506. Its content request expired without headers. | The eleven-drop condition failed. No barrier was recorded. Owner returned 502 without insertion. Three content reads including warm 24, zero warm hits. The additional requests are distinct invocations. |
| 7345 · LHR 1 s slow | All 11 dropped. Owner began content at 8.353, recorded no headers or insertion and handed off 504 at 1,001.424. Origin current to content was 553, then 702 to first barrier. | The barrier alone did not establish publication. Two reads including warm 19, zero warm hits. Marker, scheduling and transport delays remain unresolved. |

The [earlier replay](https://github.com/pulse-compute/pulse/pull/679) compared the owner's verify receipt minus the follower's current receipt across successful single fills in prompt, slow and revocation trials. Exclude 16 revoked readers and 22 followers of failed owners. Predicting hit below 150 ms gives 184/184 application and 162/162 probe matches. The largest hit gap was 112 ms and the smallest timeout gap was 189 ms across both lanes. **Every threshold above 112 through 189 ms yields the same split.** This retrospective association cannot identify a wait duration or justify tuning the cap.

## Ownership and access

Pulse enforces the admitted operations, original request clock, cutoff, delivery and invocation lifetime. The package owns cache operations, the declared cap and reserve, and pending-handle and claim cleanup. A waiter may drop its handle. Only an owner may spend a matching one-use claim. An unknown write outcome permits no blind retry.

The consumer chooses the authoritative key, checks scope and revision before lookup, validates bytes, and rechecks authorization before serving or filling. The protected handler cancels a rejected miss, denies revoked reads, rejects changed versions and fails closed on bad bytes. Optional omission and required 503 are application choices on timeout or skip. An authorized uncached path, stale display window or browser fallback requires a separate consumer decision. A cache hit grants no access.

## Separate local check of the provisional standalone arm

The same protected handler and plan ran twice against the pinned standalone builds on Viceroy 0.22.0. The site names in this lane designate isolated local processes. They provide no evidence of network placement or distributed marker visibility.

| Run | Score | Responses | Rechecks | Content reads | Peak wake lag |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 178/180 | 1,028 | 812 | 169 | 27.335 ms |
| Unchanged repeat | 180/180 | 1,028 | 824 | 168 | 8.350 ms |

Both misses came from slow probes in the first run. In 3339 three followers woke 25.089–27.335 ms after cutoff and correctly dropped. In 7339 the owner recorded content headers at 966.47 ms and body completion at 1,003.75 ms. The phase exceeded the 1 s deadline. There was no verify, insert or success delivery. The 504 was followed by a fresh fill on warm request 13, causing a second read and barrier. The trace does not isolate the time spent inside a synchronous read from scheduling between samples. Keep both misses for review. The second run cannot erase them or change the hosted verdict.

## Paired retest after separate approval

1. Freeze two arms from [retest.json](retest.json). Use the retained historical fixture and the provisional standalone package, each with its own grant and both the unmodified application and separate instrumented probe at 1,000 and 2,000 ms. Verify the ordered plan, package manifest, tarballs, Wasm and probe sources before admission. The development Pulse pack still reports RC.1. Use the pinned source and digest instead of resolving that label from the registry. The standalone handler changes only the package import. Do not substitute a rebuild silently. A changed release candidate, grant, helper protocol or binary needs a new reviewed manifest and complete run. Generate fresh isolated credentials and stores. Pin helper source, effective configuration and new helper hashes before scoring. Historical helper hashes identify the prior run only.
2. **Diagnostic pass, unscored.** At both sites and budgets, replay all five timing modes with separate keys. Measure authorization round trips, marker writes, first visible reads, strong listing, held and dropped signals, owner content through verify and insert/close, follower readiness through release, delivery and handoff. Use trial-scoped acknowledgements to show a pending reader before owner publication, all slow drops before release and revocation before verification. Pin separately instrumented diagnostics. Keep this traffic and any extra handshake out of the scored arms. Never align independent guest clocks by subtraction.
3. **Readiness.** Isolate both arms and budgets on fixed versions. Confirm the direct ping within 20 attempts, then run four direct batches per site with 12/12 expected denials required on the last batch. Run six unscored conditioning waves per role, then require two consecutive complete 12/12 denial batches per role and site within eight attempts. Reject any unauthenticated success. Keep failed starts as unscored evidence. Retry only read-only admission, at most six checks. Verify identical site placement for relay, application and origin throughout. Record before/after versions, configuration and teardown.
4. **Score once per arm.** Run the frozen plan in order on separate cold keys and stores. Each IAD/LHR × budget cell has 25 policy trials plus two repetitions of five modes for each of application and probe. Require 45/45 and 257 responses in every cell, 180/180 and 1,028 responses per arm. Keep roles, arms and budgets separate. No measured retries, replacement trials, pooling, timeout changes or partial promotion.
5. **Require the original oracle and overlap evidence.** Preserve the 40 ms prompt and 700 ms slow holds. The held check must succeed. Prompt needs one fill, eleven follower hits and a probe showing at least one initially pending reader transferring before cutoff into a hit. Slow needs five omissions and six unavailable responses, all eleven probes initially pending with full caps and dropped, then the owner's single acknowledged barrier before publication. Revocation needs pending 01, acknowledgement, release, timely transfer and rechecked 403 plus allowed sibling hit. Cancellation (403) and interruption (504) require an independent refill. Require every expected warm hit. Application outcomes cannot supply missing probe evidence.
6. Require all policy cases including scope separation, withdrawal, version changes, bypass, rollback without purge, expiry and refill. Require 1,028 current checks, 824 rechecks, 168 reads, eight confirmed probe revocations and 88 confirmed slow probe drops per arm. Require complete receipts, correct grants, no late transfer or delivery, no cleanup failures, no duplicate sends or disclosure, and peak wake lag ≤25 ms. Missing evidence or any failed gate keeps qualification on hold. Escalate a demonstrated generic violation as a Pulse blocker. Review any ambiguous violation before making a support claim.

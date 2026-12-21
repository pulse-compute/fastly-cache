# FC-R2 · Required reads after a bounded cache wait

**Decision for FC-R3.** A reader that already serves a verified, immutable object from origin may opt into one ordinary origin GET after a live cache timeout or skip. It must still be allowed to read that exact object and have enough time to verify and deliver it. A waiter never gains a fill right this way.

This is a consumer contract for qualification. The [strict example](../examples/required.ts) still returns 503 on timeout or skip. The [optional example](../examples/optional.ts) can omit the value. Keep both as regression controls. The package ABI, wait parameters, grants, direct JavaScript behavior and hosted hold are unchanged.

## Division of responsibility

- **Pulse** owns the original monotonic deadline, lifecycle, effect admission and at most one downstream response. It must enforce the time check at actual origin dispatch. Clock regression, clock failure or hard expiry suppresses late values. Expect the provider timeout response (504) when still connected. Termination can prevent any response or observable cleanup.
- **The package** performs at most one lookup per invocation. Its 150 ms cap and 250 ms continuation reserve govern readiness. Pre-dispatch skip creates no handle. A live timeout or skip after dispatch drops the pending handle exactly once. A transferred handle cannot be dropped again. Failed cleanup is an error. Only a delivered miss issues a claim, including after a previous owner disappears.
- **The reader** selects the mode before lookup, owns responses and supplies the existing uncached path, a bounded cost profile and current authority. No user header can enable fallback, select a deadline or grant access. If the provider cannot enforce the profile, leave the route on its original uncached implementation. Inside an already active experiment, missing cost or admission evidence stops the read.

## Outcome contract

Run normal authentication, permission, revision, policy and conditional checks first. Denial and a valid 304 do no lookup or result GET. Retain the control's final checks for a 304. Keep uncacheable objects on the control path. After a wait, confirm authority and the winning immutable reference before reading. A changed winner cannot be silently replaced by a new selection.

| Observation | Allowed work for the opted-in reader | Settlement and response |
|---|---|---|
| Hit | Verify the text against the trusted byte length and digest, including an empty value | No origin GET or mutation. Apply the final checks. |
| Miss | One admitted owner GET. Verify the origin object and decoded text, then recheck eligibility before fill. | Fill once with the original key, context and claim. Cancel once if abandoning before fill while active. |
| Bypass | Classify disabled, stale, unavailable or too-large. Use the admitted uncached read independently of timeout accounting. | No claim, stale response, refill or repair. |
| Live timeout or skipped | Only after waiter cleanup, apply the admission rule below. A permitted GET uses the same verified origin path as the control. | No acquisition, fill or cancel. Insufficient room or saturation returns controlled unavailability (503). Optional content can be omitted with normal access checks. |
| Error, invalid hit, invalid origin or incomplete verification | Stop. Reject truncation, wrong digest, wrong length and malformed text. Never turn an error into a miss. | Return unavailability without bytes. Cancel an outstanding unused miss claim. No retry or cache repair. |
| Cancel or lost cancel acknowledgement | Record cancellation or uncertainty. Release locally once. | No second cancellation, fill, lookup or GET. Preserve the original failure. |
| Fill completes, bypasses or returns an error | Record filled, bypass, not-written, committed or unknown separately from delivery. The one-use right is spent. | A verified origin result can still be served after final checks. Never repeat a mutation, infer success from 200 or infer a failed write from 504. |

Recheck current access, selected view, policy and winning revision after fetching or waiting and immediately before sending protected bytes. Use the control's denial, conflict or unavailable outcome when a check fails. Withhold the body and its validator on failure. A late fill by another request cannot resume the waiter. Hard expiry overrides any proposed application response. Explicit cancellation requires a live invocation. Keep driver disposal of unspent rights and record any unobserved release separately.

## Admission at the origin

Measure in integer nanoseconds on the **original** monotonic request clock. Re-sample after cleanup, fresh authorization, and any queue delay at dispatch. Let `R = originalDeadline − now`. The reader must have a finite, enforced allocation for each applicable phase.

| Allocation | Work covered |
|---|---|
| O | One signed result GET through body completion, including transport |
| V | Byte count, digest and representation verification |
| F | Final permission, policy and winner checks |
| S | Building and sending the response, including protected failure handling |
| C | Owner only. Pre-fill checks and one settlement or cleanup attempt |

Dispatch only with current permission, existing origin capacity, no prior result GET and **R > O + V + F + S + C**. Omit C for non-owners. Every included term must be positive. Reject exact fits and never round time up. Stop accepting the GET result at `now + O`, preserve the remaining allocations and check the original clock again at each boundary. If a phase overruns, abandon the read while still able to respond. A synchronous host call may overrun a cutoff. Suppress its late result and record the overrun.

Use measured, versioned per-route costs and enforceable transport limits in qualification. The test profile of 200 + 20 + 60 + 20 ms and 50 ms extra for an owner illustrates the arithmetic only. With 300 ms left a non-owner using this profile must stop. One additional nanosecond admits the attempt. A reader with smaller measured costs can fit even after a pre-dispatch skip.

**Implementation dependency.** The provider can observe the original deadline. The current handler clock is wall time and the lookup status carries no remaining budget. FC-R3 needs a provider-enforced check at the read boundary. Do not infer headroom from a status, a successful active check, elapsed wall time, the 250 ms reserve or a fresh per-call timer.

## Work bound and evidence

Count every actual dispatch, including errors, abandoned requests, redirects and hidden retries. Disable automatic retries and redirects for this read. One invocation gets at most one result GET across owner, bypass and fallback paths. No relookup, second claim, hedge or second wait. Retain existing origin concurrency and load shedding. Do not queue past the admission check without sampling again.

For N eligible requests that would each read once uncached, total result GETs cannot exceed N. One owner and 32 timed-out waiters may therefore cost 33 GETs, including 32 duplicates relative to perfect collapse. There is no global one-GET guarantee. Report both comparisons by cohort, and keep capacity and contention claims open until measured.

Record normalized lookup outcome and reason, dispatch/skip phase, selected wait, elapsed and remaining time at cleanup and dispatch, profile and gate decision, owner status, actual GET attempts by path, validation and final checks, fill/cancel outcome, handle cleanup, deadline/abort, attempted sends and observed completion. Distinguish zero, failed and unobserved. Never log keys, claims, headers, credentials, actor identifiers or payloads. Use synthetic cohort IDs for grouping.

Run `npm test` or `node --test test/required-read.cases.mjs`. The [reference model](required-read.mjs) describes expected work from synthetic facts. It performs no I/O. FC-R3 must compare independently observed events against these decisions, including late results, lost owners and saturation. FC-R4 must replay the full consumer against the control and verify body, status, validators, isolation and rollback. Hosted cancellation and duplicate demand require separate evidence.

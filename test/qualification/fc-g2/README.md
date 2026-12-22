# FC-G2 · Two readers waiting on one owner

**Local regression only.** A passing run reproduces a strict availability failure. It earns no credit in the [hosted retest](../README.md). The [support rules](../support.md) and publication hold remain unchanged.

## What reproduced

Three runs each covered 16 trials. Each row below has 12 trials across the unmodified application and probe at 1 s and 2 s deadlines. Every trial used a fresh key, origin and Viceroy process. There were 240 responses, including recovery checks.

| Path | Hold after withdrawal | Withdrawn request | Eligible sibling | Value GETs through the pair | With recovery |
|---|---:|---|---|---:|---:|
| Strict cache | 40 ms | 403 after recheck | 200 hit | 1 | 1 |
| Strict cache | 250 ms | 503 timeout | 503 timeout | 1 | 1 |
| Cache disabled | 40 ms | 403 after recheck | 200 bypass | 3 | 4 |
| Cache disabled | 250 ms | 403 after recheck | 200 bypass | 3 | 4 |

The strict 250 ms pairs finished **149.9–153.1 ms after withdrawal**, before the owner was released. Neither follower reached final verification. The owner then filled and a warm reader hit. A new request using the withdrawn credential received 403. It cannot satisfy the original request. No withdrawn reader received the protected value.

In the cache probes both followers independently witnessed pending state in every trial. All 12 prompt waits transferred and all 12 delayed waits dropped. Dispatch to wake was 41.2–59.8 ms and 149.7–151.2 ms respectively. A whole-millisecond select grant can expire slightly before the 150 ms cap. No transfer completion crossed the cutoff and the cleanup failure bit stayed clear. Interruption and disposal bounds need separate tests.

## Reproduce

Use the Linux x64 Viceroy 0.22.0 binary in the [FC-G1 pins](../fc-g1/pins.json), Node 24 and an unmodified [FC-G1 replay](../fc-g1/README.md) extract. No registry, account, hosted resources or deployment are needed. From the repository root, set `REPLAY` to the extract and `PULSE_VICEROY_BIN` to the executable.

```sh
set -eu
suite=test/qualification/fc-g2
node --test "$suite/review.cases.cjs"
work=$(mktemp -d)
node "$suite/run.cjs" "$REPLAY" "$work/run"
node "$suite/review.cjs" "$work/run/local.json" > "$work/review.json"
```

The runner checks the full G1 inventory and binary hashes before launch. It stops at the first failed trial and saves available observations in `incomplete.json`. A missing or duplicate witness, an out-of-order barrier or a short hold is a coordination failure. Preserve incomplete runs separately. The reviewer rejects partial matrices, reused keys, changed inputs and any score claim. CI runs synthetic acceptance and rejection tests. Real timing needs an uncontended worker and the external inputs.

## Ordering and evidence

1. Pause the owner at its final verification after the value GET. Launch the two original followers only once the origin has that request.
2. For the application, wait for both admissions. Admission alone leaves pending state unknown. For the probe, park both pending notifications. Each follower has a distinct random credential with the frozen probe's `.01` observation suffix. The origin identifies the principal by the **entire** credential, rejects a duplicate, and waits for two independent notifications. Require readiness zero and a successful acknowledgement in each matching guest trace.
3. Withdraw one principal, acknowledge the probes and hold the owner for at least the selected interval. Notification time consumes the original grant. The 250 ms injection is independent of the 250 ms continuation reserve. With caching disabled the same handler runs its direct branch. Park both final verification requests before withdrawal and answer them at release. This control spends one GET per reader and never attempts a lookup or fill.
4. Require both slow cache responses before owner release. For prompt cache reads require both rechecks after owner approval. Check status, result, body, validators and GET counts. After all three responses, issue a warm read and then a fresh request with the withdrawn credential.

Driver event order and hold durations use one monotonic clock. Only compare guest times inside one invocation. The review prints named nanosecond fields for each probe response. Application guest times are unavailable. The probe observes insertion and close around publication. The application reports a successful fill followed by warm reuse. Neither the origin's approval nor the client receipt is the exact publication time.

The raw `wait` fields are dispatch, observation, readiness, select entry, grant in ms, wake, release completion, action (0 none, 1 drop, 2 transfer), settlement sample, delivery sample, handoff, acknowledgement and cleanup failure. The `stages` fields are initial admission start/end, value start/headers/body, verification start/end, insert and close. Absent timestamps are −1. These frozen probes do not sample the exact decision or transfer start. Do not infer those instants, host disposal or production frequency from this test.

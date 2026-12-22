# FC-G3 · Interruption and same-key recovery

**Hold.** Every sibling completed locally, but Viceroy 0.22.0 panicked in the downstream worker on every socket disconnect. There is no bounded host disposal result. This unscored test leaves the [support decision](../support.md), publication status and hosted record unchanged.

## Frozen test

The [protocol](protocol.json) fixed three bursts per scenario, 1 s and 2 s budgets, 20 ms between the socket close and release, and a 350 ms observation window after the last independent response. Four Viceroy processes each served all three bursts for one budget and guest. Each trial had a new key. The driver kept each process's accounting across trials.

- The verified [G1](../fc-g1/README.md) probes ran the disconnect and cancellation cases. The driver closed a real HTTP socket while the owner held its miss at final verification or the follower had independently signalled pending. The origin denied that follower on recheck. The owner remained authorized in the owner disconnect test.
- The [diagnostic copies](pins.json) trap before consuming a pending handle or after verification with a live claim. The direct trap uses the same verification hook with caching disabled. The build verifies parent and output hashes and compares Wasm import signatures.
- Fault injection reports a lost acknowledgement after the real writer close, withholds a transaction close after real cancellation, or withholds a pending drop after select expiry. These are deliberate guest-side failures. The last case starts the sibling after the waiter's failed drop. The others establish the sibling barrier before releasing the owner.
- The direct controls use the handler's disabled branch. They do no cache work. Each client request uses its own connection. The reviewer joins request-specific Viceroy ABI events to the driver and checks operation order, wait and cleanup signals, responses, mutation counts, new same-key checks and warm reuse. It separates the independent denial from the interrupted request.

## Reproduce

Use Node 24 on Linux x64. Set `PULSE_VICEROY_BIN` to the pinned executable and `REPLAY` to a verified FC-G1 extract. No deployment, credentials or external registry are needed. Run from the package root on an uncontended worker.

```sh
set -eu
suite=test/qualification/fc-g3
node --test "$suite/review.cases.cjs"
work=$(mktemp -d)
node "$suite/run.cjs" "$REPLAY" "$work/run" || test "$?" -eq 2
node "$suite/review.cjs" "$work/run/local.json" > "$work/review.json" || test "$?" -eq 2
cmp "$work/run/review.json" "$work/review.json"
```

**Exit 2 means a complete run with a hold.** Exit 1 indicates an invalid record, failed assertion or harness failure. Preserve any `incomplete.json`. The reviewer rejects a changed schedule, reused keys, missing overlap, an incorrect wait grant, late observed transfer, duplicate mutation or send, a protected response to a denied reader, and missing recovery checks. Ordinary CI tests the reviewer with synthetic records. It does not re-run the timed experiment.

## Observations

Each scenario ran six times. Counts below are per trial and include the same-key check, warm check and denied request. There were 318 client requests, 300 HTTP responses and 18 intentional disconnects.

| Intervention | Interrupted or original response | Sibling | Value GETs |
|---|---|---|---:|
| Owner disconnect | Socket closed, owner still filled | Hit | 1 |
| Pending follower disconnect | Socket closed, guest attempted 403 | Hit | 1 |
| Owner cancellation | 403 | Refill | 2 |
| Owner trap | Engine 500 | Refill | 2 |
| Pending follower trap | Engine 500 | Hit | 1 |
| Lost writer acknowledgement | 503 after publication | Hit | 1 |
| Failed transaction close | 403 with failure bit | Refill | 2 |
| Failed pending drop | 503 with failure bit | Hit | 1 |
| Direct disconnect | Socket closed, guest attempted 200 | Bypass | 4 |
| Direct trap | Engine 500 | Bypass | 4 |

All 48 cache trials showed one insert, a same-key hit and a warm hit. All 18 sibling refills completed 1.84–4.35 ms after release. The second GET in those trials replaced the abandoned owner's read. All 60 independent denied requests returned 403. No duplicate send or insert was observed. Lost acknowledgement produced a failed response even though the sibling observed the committed value. A retry would risk a second mutation.

**Timing and disposal limits.** Driver intervals are monotonic, from release to receipt. Guest samples use only the individual invocation clock. The frozen probes expose transfer completion for returned traces. A disconnected client has no guest receipt. A trap supplies no final guest clock or cleanup bit. An ABI attempt is neither proof of delivery nor proof of host reclamation.

All 18 disconnected requests reached a downstream send attempt without a logged return or request completion. Both original-probe processes accumulated 3, 6 and 9 unmatched sends by burst. No origin requests remained open at the checkpoints. The diagnostic guests left 12 pending handles without explicit release and 12 acquisitions without explicit close across traps and injected failures. The trace cannot resolve their eventual disposal. Unmatched observations are a qualification blocker. They do not prove live work or a memory leak.

A separate local control using a 266-byte Wasm relay with four Fastly imports and no Pulse or cache dependency reproduced the worker panic on 3/3 disconnects. The next healthy request succeeded each time. This isolates a local engine behavior. It establishes no shared Pulse defect or hosted outcome.

The captured full run has SHA-256 `858dca64c1a08c6d7b90212b2f25d89ec80c02170e24c5345e57486d84da4a79`. Its review has SHA-256 `371ba350a363ee89dd686cbf4a77126815ac59b4474ff1ec6f01adb752815576`.

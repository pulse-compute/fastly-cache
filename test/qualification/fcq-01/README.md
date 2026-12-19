# FCQ-01 · Bounded wait diagnostics

**Unscored. Hosted support and publication remain on hold.** Four diagnostic guests cover the historical fixture and standalone package at 1,000 and 2,000 ms. [Pins](pins.json) identify their parent probe sources, grants, generated sources, compiler, Wasm and ordered trace fields. Treat any changed byte as a new build. Keep these binaries, synthetic keys and extra handshakes out of the [FCQ-00 run](../fcq-00/README.md).

## Reproduce locally

Use Linux, Node 24.18.0, npm 11.21.3, the extracted FCQ-00 evidence and a populated npm cache for its third-party lockfile. Start at the fastly-cache repository root. Set the Viceroy path to a trusted 0.22.0 binary. No provider account or credential is needed.

```sh
set -eu
node --test test/qualification/fcq-01/trace.test.cjs
work=$(mktemp -d)
PULSE_VICEROY_BIN=/path/to/viceroy node test/qualification/fcq-01/build.cjs "$FCQ00/artifacts" "$work/results"
```

The builder verifies the complete freeze before installation, installs offline in a temporary consumer and compiles copies of the pinned sources. Each hook must match once. It compares Wasm import signatures to the corresponding parent, checks new hashes against Git and runs 32 synthetic clock cases. Omitting Viceroy skips only the loopback matrix. CI runs the dependency-free tests. Full reproduction needs the external bundle.

- `identity.json` must match the checked-in pins. Use a new output directory for every attempt.
- `boundary.json` exercises both sides of the cutoff, exact equality, reserve clamping, sub-millisecond skips, exhaustion before select and a blocking transfer. Four deliberate overruns must be flagged.
- `local.json` records 20 Viceroy trials and 100 responses with event order and numeric guest observations. Each guest runs prompt, slow, revocation, cancellation and interruption once. A rejected trial writes available numeric samples and events to `incomplete.json` and stops. These are local instrumentation checks only.

## Reading a trace

The only diagnostic header is `x-fcq-01`. Decode it with `inspect(raw, { budget, status, label })` from [trace.cjs](trace.cjs). The budget comes from the pinned deployment and the label from `x-result`, or null when absent. The wire format contains fixed integer fields. It excludes access headers, keys, bodies, transaction handles and claims. Never expose the diagnostic build to user traffic.

| Fields | Meaning |
| --- | --- |
| `dispatch`, `cutoffNs` | Actual provider start and armed cutoff, relative to invocation entry in ns. Check against the earlier of dispatch + 150 ms and deadline − 250 ms. An unarmed cutoff is −1. |
| `observed`, `readiness`, `acknowledged`, `ackEnd` | Snapshot after lookup and optional pending marker. The marker consumes the original allowance. |
| `enter`, `granted`, `selectStart`, `wake`, `selectStatus`, `selected`, `decision` | Provider grant sample, floored timeout in ms, actual select call brackets, return status, selected index and provider clock used for the outcome. A timeout index is −1. An uncalled select uses index −2 and zero grant. |
| `releaseStart`, `releaseAt`, `transfer`, `releaseStatus` | Host call start and return. Action 1 drops the pending handle, 2 attempts transfer and 0 means no pending handle. Check status before interpreting success. |
| `cleanupAt`, `cleanupFailed`, `settled`, `delivered`, `handoff` | Last observed cleanup and sticky failure bit, lookup ticket consumption, accepted delivery and pre-send observation. A missing timestamp is −1. A 504 can precede disposal, so a clear bit alone cannot prove reclamation. |
| `phase*` | Current authorization, content headers and body, recheck, insertion and close within the same invocation. |

A readiness decision at or beyond cutoff must drop. A transfer started before cutoff can return later because the host call blocks. The package caps readiness waiting. The stricter qualification check flags a crossed cutoff separately from a late start. The synthetic 149 ms wake plus 2 ms host delay exercises that distinction. It establishes no cause for the historical misses.

## Trial ordering

The local origin issues fresh trial credentials and isolated eight-segment keys under `fcq01:`. Only a pending reader 01 with a matching trial segment sends the marker for prompt or revocation. The origin records the acknowledgement or revocation before releasing content. The slow owner waits at least 700 ms and requires all eleven successful drops before release. Prompt retains a 40 ms minimum hold. Cancellation and interruption require an independent refill. Each trial checks a warm read.

Use acknowledged events for ordering across invocations. Local memory does not measure hosted marker writes, visibility, strong listing or POP placement. Those require separate hosted evidence. Guest observations add clock reads and some modes add a marker round trip. Never infer production latency or regrade an uninstrumented result from this lane.

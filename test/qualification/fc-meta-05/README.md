# FC-META-05 · Hosted Compute metadata

**Decision, 2026-12-22.** Keep the opt-in reader for RC.2. The hosted results support per-request diagnostics on a shared representation with the existing Pulse contract. Keep headers disabled by default. Hosted stdout delivery remains unverified.

The run used [Pulse 6baa703](https://github.com/pulse-compute/pulse/commit/6baa703cc1a31aa8df58688506ef6f005286d46c) and [fastly-cache 5442406](https://github.com/pulse-compute/fastly-cache/commit/5442406c14f1b731868a944e312c4799a2ab83fc). The local Pulse packs still identify as RC.1. The comparison uses the same compiler, cache package, required lookup grant, key, publication checks, response and 30 s fill TTL on both Native readers.

## Hosted behavior

- All 1,344 measured requests in 78 batches returned HTTP 200, exactly `Featured` and `Cache-Control: private, no-store`. There were 233 reported hits and 7 fills on the 240 Native requests with headers enabled. Other modes expose no cache outcome.
- All 24 Native/JavaScript pairs agreed on POP, execution region, country, subdivision and three device flags. The JavaScript [probe](probe.ts) checks provider values only. Each of the 264 diagnostic responses had a distinct 32-digit hexadecimal trace. A sandbox trace should not be used as a guaranteed unique request ID.
- Denver reported US-Central, Ashburn US-East and London EU-West. The serving POP agreed with the Compute driver and the reader's metadata. London's peer geo was GB/LND on 32 responses and US/TX on 56. An intermediate service can change which peer the reader sees. Keep peer geo separate from both execution location and end-user identity.
- In mobile/tablet/bot order, the iPhone returned true/false/unknown, iPad true/true/unknown, crawler false/false/unknown and missing User-Agent unknown/unknown/unknown. Each profile appeared 66 times. These results confirm overlapping flags and missing data. They provide no positive hosted evidence for bot detection.
- The driver sent conflicting diagnostic headers. The control, off and log responses returned none of the nine fields. In headers mode, the values came from the current request and cache outcome. The installed fixture passed 13 controlled cases and four Viceroy requests. A separate eight-request Viceroy check of the same Wasm saw two stdout lines in log mode and zero for missing, disabled and denied cases. Hosted managed log-tail reads returned empty windows, so the log measurements below cover the configured mode only.

## Overhead

The [control](control.ts) Wasm was 36,482 bytes. The observed Wasm was 43,907 bytes in all three configurations, an increase of 7,425 bytes (20.4%) including the extra config read, metadata, formatting and logging. Both Native hashes reproduced in a fresh build. The JS probe and driver serve different purposes and are excluded from this size comparison.

Each timing cell is p50 / p95 in milliseconds for 72 reads. The final column is the nearest-rank median of the 72 individual observed-minus-control differences in the same batch and client group.

| Configured mode | POP | Control | Off | Observed | Paired median |
| --- | --- | ---: | ---: | ---: | ---: |
| Headers and logging | DEN | 5 / 119 | 4 / 74 | 8 / 72 | +2 |
| Headers and logging | IAD | 62 / 244 | 67 / 210 | 60 / 201 | +2 |
| Headers and logging | LHR | 4 / 70 | 4 / 174 | 7 / 81 | +2 |
| Logging only | DEN | 4 / 131 | 4 / 27 | 6 / 60 | +1 |
| Logging only | IAD | 8 / 178 | 9 / 214 | 9 / 163 | 0 |
| Logging only | LHR | 4 / 91 | 6 / 162 | 4 / 79 | +1 |

The [Compute driver](driver.js) measures whole milliseconds from fetch through body consumption with HTTP caching bypassed. It rotates and reverses reader order and uses one synthetic client per triple. The sample includes service hops, scheduling and cache operations. Off and observed run identical bytes on separate services. The two rounds ran at different times with fixed control and off services because only two new Config Stores were available. IAD's control median moved from 62 to 8 ms between rounds. Compare within rounds only. The wide tails preclude a CPU estimate or a p95 guarantee.

Of 38 readiness batches, 13 returned HTTP 500 during initial service propagation. The first log-mode checks still saw headers after the config update. Every route completed two clean log-mode batches before scoring. No measured batch was retried or discarded. Active versions, packages, domains and relay targets were checked again after measurement. All five Compute services, two VCL relays and two Config Stores were retired and verified absent or deleted with no active version.

## Replay without credentials

[Results](evidence/results.json) contain aggregate checks and deployed Wasm hashes. [Timings](evidence/timings.json) retain each arm in matching order by batch and group. Raw traces, service names, guards and journals stay private. Run from the repository root with Python 3.11+.

```sh
suite=test/qualification/fc-meta-05
python3 -B "$suite/test_verify.py"
```

## New isolated run

First run the [installed observation check](../../README.md#observed-reader) with Viceroy. Use its trusted results, original packs, populated npm cache, Node 24 and prepared Pulse checkout with the Fastly SDK 3.43.1 and esbuild 0.28.1. Choose a new private directory outside the repo. The builder checks the installed receipt and tarballs. The driver embeds a fresh guard digest, so expect a new hash.

```sh
bash "$suite/build.sh" "$packs" "$installed_results" "$pulse_checkout" "$run"
```

Only the controller needs `FASTLY_API_TOKEN`. Use an isolated QA account with capacity for the resources above. The following commands create and activate billable resources. The driver and relays require the run guard. The temporary readers serve public synthetic data. Keep the journal until retirement succeeds. Use one controller at a time.

```bash
set -e
control() { python3 -I "$suite/control.py" "$1" "$run"; }
sample() { env -u FASTLY_API_TOKEN python3 -EBs "$suite/sample.py" "$run" "$@" driver iad lhr; }
test ! -e "$run/resources.json"
trap 'control retire' EXIT
control init
control readers
control headers
control driver
control relays
control verify
sleep 90
sample ready parity 0+1
sample ready time 0+1
sample score parity 10+2
sample score time 20+12
control log
sleep 90
sample ready time 0+2
sample score time 20+12
control verify
control retire
trap - EXIT
python3 -I "$suite/verify.py" "$run" "$run/report"
```

The sample count uses start+count. Readiness checks gate scoring. If running interactively during propagation, use higher numbers for additional readiness batches. A scored file is created exclusively, including failed attempts. Verification rejects missing or extra batches, routing drift, mismatches, repeated traces and incomplete retirement. If interrupted during cleanup, repeat `python3 -I "$suite/control.py" retire "$run"` with the same journal.

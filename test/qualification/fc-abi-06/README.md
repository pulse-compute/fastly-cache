# FC-ABI-06 · Core Cache qualification

22 December 2026 • [Cost tables](measurements.md) • [Offline checks](check.test.mjs) • [Protected schedule](sequence.py)

**Implemented 15 of 18 adjusted calls (83.3%) and 15 of 29 full calls (51.7%).** The separate hosted inventory qualifies all 15. The grouped protected run passed 92/92 cases and 516 response checks. The first run passed 87/92. Both sets of receipts are retained.

## Reader choice

**Adopt inspection as an opt-in.** It gives the handler object age, maximum age, hit count, configured stale window and revision proof. Select it when those fields will be used. Keep ordinary lookup as the default. Missing telemetry must leave visibility and eligibility unchanged.

**Adopt refresh for unchanged content with current authority.** In 298 matched stale-owner rounds each insertion arm wrote 2,384 bytes and refresh wrote zero. All 372 observed refresh owners produced one update and a subsequent fresh read of the expected body with matching proof. The refresh path can avoid one full-value origin read per eligible owner if the caller can confirm the winner and validator without fetching the body. The diagnostic supplied that decision locally. It measured no remote origin savings. Revalidate before every update and retain the final permission check before delivering content. A revision change cancels the old claim and requires a separate invocation on the winning key.

This is a package decision. Publication, service changes and migration of any application require separate decisions.

## Coverage

| Core Cache operation | Implemented evidence | Hosted success |
| --- | --- | --- |
| `transaction_lookup_async` | Installed pending lookup | Protected prompt followers acquired their objects |
| `cache_busy_handle_wait` | Transfer on readiness | Prompt followers returned verified bytes |
| `close_busy` | Bounded timeout | Instrumented slow followers released pending handles without transfer |
| `get_state` | State-driven claim selection | Found owner 15 and overlapping follower 7 |
| `get_length` | Bounded body read | Successful length-checked fresh reads |
| `get_body` | Hit text validation | Expected bytes on both revision keys |
| `close` | Checked disposal | Diagnostic transaction closed once, handles balanced |
| `transaction_insert` | Installed cold owner | Cold fill followed by a verified hit |
| `transaction_cancel` | Claim release | Revoked and superseded owners closed without writing |
| `get_age_ns` | Inspection | Successful hosted read and age below maximum after update |
| `get_max_age_ns` | Inspection | Returned 60 s after refresh |
| `get_hits` | Inspection | Successful getter and [installed object counters](../fc-abi-03/evidence.json) |
| `get_stale_while_revalidate_ns` | Inspection | Hosted windows of 0 and 120 s, 30 s after refresh |
| `get_user_metadata` | Parsed v1 revision and validator | Proof recovered before and after update |
| `transaction_update` | Verified found owner | One refresh under overlap, unchanged body and no writer |

The [baseline](../fc-abi-00/baseline.json) counts 29 names. Excluding ten replacement calls and synchronous transaction lookup leaves 18. Ordinary lookup, ordinary insert and transactional insert with stream-back remain deferred at the hostcall level. The package's `lookup` uses asynchronous transactions. Options, HTTP Cache, body I/O and readiness add no calls. The verifier checks the installed union and derives a separate hosted evidence map from successful outcomes, including [typed probes](../fc-abi-01/evidence.json) and [installed refresh](../fc-abi-05/evidence.json). Viceroy's unsupported getters and the injected missing results earn no hosted credit.

## Cost and regression investigation

Each of three windows used 102 rotating matched rounds per POP. A driver issued independent requests on the same synthetic key to three separate services. Each round performed a cold seed, fresh hit, denial and revision change. Timing includes routing, execution and receipt of the full response. The reader header and driver placement agreed throughout. Failed starts and rollback propagation are separate. A DEN denial lookup reacquired a miss and returned the test marker `cancelled` with HTTP 200. It delivered no cached content. The raw sample remains in the trace and the other 305 matched DEN denials returned 403. The protected reader has its own strict 403 oracle.

| Required installed guest | Wasm bytes | Change | Fresh hit p50 / p95 DEN, ms | Fresh hit p50 / p95 IAD, ms |
| --- | ---: | ---: | ---: | ---: |
| Ordinary + metadata writer | 38,088 | — | 4 / 11 | 7 / 163 |
| Inspection | 39,207 | +1,119 | 5 / 12 | 7 / 136 |
| Refresh | 41,263 | +3,175 | 5 / 14 | 7 / 81 |

A pooled p95 hides variation. In the last two Denver windows both opt-ins added 1 ms at p95, above 5% on 8 and 7 ms controls. In IAD inspection added 22 and 43 ms while the ordinary p95 fell from 71 to 29 ms. Paired medians were 0–1 ms. One DEN refresh-enabled hit took 3,665 ms in window one. The request completed. These tails matter for deadline budgeting.

We checked for a change in the original path three ways. The original installed binaries, grants and import sets match FC-ABI-00 exactly. The ordinary diagnostic made zero inspection calls. The protected application and probe also matched FC-RC2-05 byte for byte. The narrower diagnostic times each transaction with a monotonic clock. In IAD inspection's fresh p95 differed from ordinary by −1.215 ms at the short cap and +1.153 ms at the long cap. Full service variation exceeds these transaction differences. The runs do not isolate a single cause for an individual outlier. Keep the getters opt-in and measure end-to-end cost on each target workload. There is no measured basis for promising a speedup or changing the default wait.

[Full results](measurements.md) include p50/p95, paired differences, getter counts, cache writes and CPU. CPU is quantized in integer milliseconds. Totals describe the wrapped transaction in the diagnostic. They cannot establish a per-request CPU saving for the installed applications.

## What ran

- Node 24.18.0, Viceroy 0.22.0, the FC-ABI-00 Pulse packs and cache implementation at 4607065. The archived RC.2 runner and the current installed package produced identical protected Wasm. The archive's historical package IDs identify the reference builds. The new consumer's archive digest is in `cost.json.gz`.
- All three comparison applications use the same 120 s metadata writer and a four-second request budget. The diagnostic checks each installed contribution against the application manifest. The ABI-05 host adapters supply distinct owner and follower instances. A one-second seed with a two-second initial age and a 120 s stale window makes the overlap repeatable. The diagnostic varies the adapter wait cap between 150 and 1,000 ms. Separate installed tests exercise both real wait profiles, a 250 ms reserve, one lookup per invocation, a 4,096-byte text limit and TTL range of 1–300 s.
- Each of 104 diagnostic rounds per cap and POP rotates equal-length arm suffixes in a shared namespace. The follower runs while the owner still holds its transaction. The owner timing includes that interval. Each participant resets only after disposal and traps on a retained handle or claim. The post-write read checks the expected text. The missing-telemetry adapter masks successful getter returns. Seeding, challenge, verification, and the new revision use separate lifetimes. Only rounds with comparable states enter each cohort. All other observations remain in the compressed trace. In 31 replacement cases the first verification still saw stale state, bypassed and then read fresh bytes. Immediate visibility is not guaranteed.
- All eight original grants were retained. The installed suite rejected 13 binding mismatches across ordinary, metadata and refresh builds, plus an unsupported target. The grant diff emitted by `verify.mjs` uses [lookup grants](../../lookup-grants.json) and [refresh grants](../../refresh-grants.json). Both original installed profiles passed 70 boundary checks, trap recovery and 12 Viceroy scenarios as a suite before and after the changes. The metadata and refresh suites passed 58 and 54 cases respectively.
- Rollback replaced the refresh service with the exact 34,580-byte FC-ABI-00 required reader and ordinary fill. Two consecutive waves returned `Featured` at both POPs. The independent optional rebuild matched 34,775 bytes. The driver, relay, probe and three reader services were retired.

## Protected-reader matrix

The first hosted run kept the FC-RC2-05 schedule unchanged. All 516 responses were recorded. Five cases missed the original oracle. In IAD 7344 the probe recorded all follower releases but the owner barrier receipt was missing. Four expected hits produced the correct authorized revision via a refill. The interval between the last successful fill verification and the next admission was 16.102 s for 8081, 31.074 s for 8083, 32.059 s for 8084 and 34.603 s for 8086. Three intervals exceeded the 30 s TTL. The shorter miss is unexplained. Origin timestamps cannot establish cache residency.

The [schedule adjustment](sequence.py) keeps the six revision steps together in one driver request per POP, just as the original runner grouped the initial hit sequence. The two sites keep the same per-site order and every request retains its own admission, receipt, invocation, four-second deadline and verification. The stale-link pause is measured inside each driver. The external relay allows 29 s for the group. The reader, TTL, origin acknowledgment window, wait caps, 25 ms wake limit and scoring oracle are unchanged. The local repeat passed 92/92 with 516 checked responses. Cases from different runs are never pooled.

The grouped hosted repeat passed 46/46 cases and 258 response checks at each POP. The interval from prior fill verification to new admission on the revision sequence was 2.716–4.009 s. All six reads hit. The two stale-link pauses were 2,011 ms each. A first version of the driver reported these pauses on the response rows. The strict runner rejected the extra field. The [offline replay](audit.mjs) checks both raw copies, validates the pause IDs and minimum duration, and retains the two values separately. The unchanged receipt audit scores the original responses. New runs keep timing in the separate file at capture time.

| Grouped run | IAD | LHR |
| --- | ---: | ---: |
| Unscored conditioning responses / scheduled | 132 / 144 | 144 / 144 |
| Conditioning 504s | 13 | 0 |
| Readiness responses / 504s | 72 / 2 | 48 / 0 |
| Policy cases | 26 / 26 | 26 / 26 |
| Instrumented pending releases | 22 | 22 |
| Peak wake lag, ms | 1.772 | 0.994 |

One IAD conditioning batch was missing. Both sites completed two consecutive clean waves for each reader before scoring. All 88 prompt followers hit. The 88 deliberate slow timeouts yielded 40 omissions and 48 required 503s. Eight cancellations and eight interrupted requests recovered. All eight revocation pairs withheld the denied response and delivered the eligible sibling's hit. The two strong receipt listings agreed on 1,136 keys. The initial listings agreed on 1,139. No late transfer, leaked claim, double mutation, wrong revision or unauthorized delivery was observed. Each matrix verified retirement of its six services and emptied KV store. Cold readiness remains an operational risk.

## Replay

From the repository root with Node 24, no credentials are needed for the committed evidence.

```sh
d=test/qualification/fc-abi-06
node --test "$d/check.test.mjs"
node "$d/verify.mjs"
node "$d/report.mjs" | diff - "$d/measurements.md"
```

The three gzip files contain JSON. Service rows encode role, phase, observed POP, status, elapsed milliseconds and classified response. Diagnostic arrays follow [round.as.ts](round.as.ts) in rotated order. Each transaction stores lookup status, settlement, state, elapsed ns, CPU ms, getter attempts, getter successes before masking, bytes written, inserts, updates, cancellations, body opens, cache closes and proof flag. The protected files contain sanitized per-request outcomes, event receipts, readiness, package digests, both strong listing hashes and retirement checks. No service address, service identifier, secret or request key is needed.

For a fresh build use absolute paths. Set `root` to a new private work directory, `packs` to the [pinned packs](../fc-abi-00/README.md), `archive` to the extracted FC-RC2-05 directory, `sdk` to the provider's node_modules containing Fastly JS Compute 3.43.1, and `PULSE_VICEROY_BIN` to the pinned executable. Install third-party inputs into the npm cache first. The local diagnostic uses loopback port 18971.

```sh
mkdir -m 700 "$root"
node test/installed.mjs "$packs" "$root/ordinary"
node test/installed.mjs "$packs" "$root/metadata" --metadata
node test/installed.mjs "$packs" "$root/refresh" --refresh
bash "$d/protected.sh" "$archive" "$packs" "$root/ordinary" "$root/reader"
node "$d/build.cjs" "$root/reader" "$root/run"
bash "$d/local.sh" "$root/run"
bash "$d/driver.sh" "$root/run" "$sdk"
python3 -IB "$d/sequence.py" "$archive" "$root/grouped"
TOKIO_WORKER_THREADS=2 RAYON_NUM_THREADS=2 bash "$root/grouped/runner/run.sh" local "$root/local"
node "$d/protected.mjs" "$archive" initial
node "$d/protected.mjs" "$root/grouped"
```

Only for authorized hosted QA, supply `FASTLY_API_TOKEN` privately to the controllers and `FASTLY_JS_COMPUTE="$sdk/@fastly/js-compute"` to the matrix runner. Each matrix creates six temporary services and one temporary KV store. The comparison uses six other temporary services. Keep the private directories until retirement is verified. The original matrix may block. Preserve its report and verify teardown before interpreting the result.

```sh
bash "$archive/runner/run.sh" hosted "$root/proof"
bash "$root/grouped/runner/run.sh" hosted "$root/final"
node "$d/audit.mjs" "$root"
bash "$root/grouped/runner/run.sh" verify-hosted "$root/audited"
```

Use the matching runner's `retire` mode with the original run path for interrupted matrix cleanup. For the comparison, run the following in a subshell. Use the next unused readiness index if more propagation time is needed. Never retry scored batches.

```sh
(
  set -eu
  qa() { python3 -IB "$d/control.py" "$1" "$root/run"; }
  samples() { python3 -IB "$d/sample.py" "$root/run" "$@"; }
  qa init
  trap 'qa retire' EXIT
  for phase in readers driver relays verify; do qa "$phase"; done
  samples ready 0 16
  for phase in comparison short long; do samples "$phase" 0 1; done
  for phase in short long; do samples "$phase" 1 26; done
  samples comparison 1 51
  samples comparison 51 102
  samples comparison 102 153
  (unset FASTLY_API_TOKEN; node test/installed.mjs "$packs" "$root/rollback")
  node test/qualification/fc-abi-01/ordinary.mjs "$root/rollback"
  cp "$root/rollback/required/main.wasm" "$root/run/rollback.wasm"
  qa verify
  qa restore
  samples rollback 0 24
)
```

After an interruption use `python3 -IB "$d/control.py" retire "$root/run"`. The [capture](capture.mjs) script reconstructs this evidence in a disposable checkout with the archive at `$root/FC-RC2-05`. It expects this specific blocked first run and successful repeat. Inspect any new outcomes independently before updating a historical receipt.

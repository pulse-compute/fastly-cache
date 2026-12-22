# Installed Fastly Native consumer

The [FC-ABI-06 qualification](qualification/fc-abi-06/README.md) covers installed reader costs, hosted Core Cache calls, protected-reader results and rollback. Run `node --test test/qualification/fc-abi-06/check.test.mjs` to replay the evidence offline.

## RC.2 lookup profiles

Use the [reviewed grants](lookup-grants.json) and a Pulse pack containing [the pre-send cleanup fix](https://github.com/pulse-compute/pulse/pull/691). The optional handler keeps `lookup` at 150 ms. The required handler uses `lookupRequired` at 1,000 ms with a 4 s request budget. Each lowers to the same canonical `lookup` with a 250 ms reserve. The opt-in FC-R3 origin fallback below remains a separate 150 ms experiment. Historical pins and results describe their original builds.

For RC.2, use Node 24 with the packed Pulse 1.0.0-rc.2 directory and a fresh output path. Set `PULSE_VICEROY_BIN` to the Viceroy executable to include transaction and recovery checks.

```sh
node test/installed.mjs /absolute/path/to/pulse-packs /absolute/path/to/new-results
```

The installed check rejects the previous 400 ms grant and exercises the 1,000 ms cutoff, the shortened 750 ms allowance with 1 s left, and the 755.628 ms sibling wait observed during qualification.

### Core Cache ABI baseline

[FC-ABI-00](qualification/fc-abi-00/README.md) pins the original readers, their grants, full Wasm imports and local execution evidence. Use this control for the ABI sprint. [FC-ABI-01](qualification/fc-abi-01/README.md) records the six-call host matrix and proposed opt-in builds.

### Conditional refresh

FC-ABI-05 adds `lookupForRefresh`, `lookupRequiredForRefresh` and `refresh`. See the [hosted results and replay](qualification/fc-abi-05/README.md) and [separate grants](refresh-grants.json). The installed `--refresh` run checks both wait profiles plus a config-backed authority example. Its controlled host covers claim reuse, cold and found ownership, revision changes, revocation, timeout, budget expiry, failed acknowledgement and cleanup. Viceroy exercises natural expiry and verifies the exact call sequence and body. Existing lookup, inspection and fill grants stay pinned.

### Freshness inspection

FC-ABI-04 adds `get_user_metadata` to the inspection profiles. The [installed evidence](qualification/fc-abi-04/evidence.json) covers 14/18 adjusted Core Cache calls and 14/29 full. The [FC-ABI-03 hosted samples](qualification/fc-abi-03/evidence.json) describe the previous reader. Use commit 758ea4c to reproduce those exact builds.

Use the source packs and Viceroy 0.22.0 executable from the [FC-ABI-00 control](qualification/fc-abi-00/README.md). Choose three fresh output paths.

```sh
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
node test/installed.mjs "$packs" "$ordinary"
node test/installed.mjs "$packs" "$inspection" --freshness
node test/installed.mjs "$packs" "$metadata" --metadata
node test/qualification/fc-abi-04/capture.mjs "$ordinary" "$inspection" "$metadata"
```

The ordinary examples must match the original binaries, grants and imports. The inspection examples each import 32 functions, 14 from Core Cache and two for the optional location fields. The [fixture](boundary/freshness.cjs) verifies 28 cases per profile with the installed Wasm, including the final nanosecond before u64 maximum, clamped subtraction, independent getter failures, stale owner and follower states, and a cold miss. The Viceroy traces verify one lookup per request, no getters on a cold miss and exactly one call per getter on a subsequent hit before the body and cache handles close. Viceroy 0.22.0 reports unsupported for hit count and stale window. Both fields must be unavailable on a successful local hit. Without Viceroy the controlled cases still run and the local replay is skipped. Capture requires both.

Inspection binds the same canonical lookup operation with an extended hit variant and a distinct runtime digest. To keep the ordinary runtime byte-identical, the builder inserts the measurement and result steps at two checked sites. If the shared lookup changes, review both sites and the affected grants. Keep the original eight grant values pinned. Reject a profile or grant mismatch before executing the guest.

The [metadata consumer](boundary/metadata.ts) selects `fillWithMetadata` instead of `fill`. Each profile imports 30 functions, including the same 14 Core calls. Its 29 [controlled cases](boundary/metadata.cjs) check the insert mask (208), byte length and content, 0 and 120-second windows, single-use claim cleanup and reads from missing or invalid records. Both profiles write the exact 256-byte record to Viceroy and compare both fields on a fresh request. The validator uses 248 ASCII bytes and a two-byte character. The six-byte prefix includes the version, revision and separators. Adding one byte must cancel the claim without inserting.

The metadata writer uses the original fill runtime with checked substitutions for arguments, validation and option fields. Mixing the two writers fails lowering. The writer and reader each include the same bounded codec under separate symbols to support independent selection. To replay the earlier private 120-second writer on the current reader, use `--window-fixture` with another fresh output path.

### Observed reader

Use a trusted local Pulse pack built from `6baa703cc1a31aa8df58688506ef6f005286d46c` ([#694](https://github.com/pulse-compute/pulse/pull/694)). That source still carries the RC.1 version string. The published RC.1 packages lack these metadata fields. Pack the exact source using `node scripts/pack-release.cjs --out /absolute/path/to/pulse-packs` in the prepared Pulse checkout. Then run from this repository with Node 24.

```sh
PULSE_VICEROY_BIN=/absolute/path/to/viceroy \
  node test/installed.mjs /absolute/path/to/pulse-packs /absolute/path/to/new-results --observations
```

This focused run checks package isolation, import signatures, the reviewed required-reader grant and the final Wasm. It writes `observations.json` and records its hash in `receipt.json`. Without `PULSE_VICEROY_BIN` the local engine replay is marked skipped. The default installed suite remains separate.

- The controlled host varies POP, trace, geo and device values, verifies the exact shared key and bytes, and checks that cache settlement precedes metadata reads. It covers delayed hits, missing hints, disabled and log-only modes, denied and revoked revisions, cancellation, invalid data, timeout, skip and an uncertain write.
- Viceroy 0.22.0 serves one fill followed by three hits on the same key. A phone, tablet, unmapped agent and repeat phone receive identical bodies. Each response and log must reflect the current device, even when the request includes conflicting diagnostic headers.

In `headers` mode the success response reports `x-pulse-cache`, `x-pulse-pop`, `x-pulse-region`, `x-pulse-trace-id`, `x-pulse-country`, `x-pulse-subdivision`, `x-pulse-mobile`, `x-pulse-tablet` and `x-pulse-bot`. All responses carry `cache-control: private, no-store`. The log and headers exclude raw addresses, User-Agent text and cache contents. This replay establishes local behavior only.

See [FC-META-05](qualification/fc-meta-05/README.md) for the hosted three-POP comparison, Wasm sizes, timing samples and replay instructions.

### Historical fixtures

Start with the [FC-G0 decision table](qualification/support.md) for ownership, access checks, result GETs and cleanup. It distinguishes a clean cache timeout from a successful protected read. The hosted hold still applies.

For the merged Pulse deadline fix, use the [FC-G1 pack and offline replay](qualification/fc-g1/README.md). Its pins are separate from the original FCQ-00 freeze.

Use the [FC-G2 two-reader regression](qualification/fc-g2/README.md) to compare a delayed owner with the cache-disabled control. The local test reproduces the strict availability failure without changing the hosted score.

The [FC-G3 interruption run](qualification/fc-g3/README.md) records recovery after disconnects, traps and settlement faults. Host disposal remains unverified and the Viceroy disconnect check is on hold.

For the integrated toolchain, see the [FCQ-00 candidate and hosted acceptance criteria](qualification/fcq-00/README.md).
Use [FCQ-01 diagnostics](qualification/fcq-01/README.md) to inspect wait, release and delivery timing in a separate local build.
See [FCQ-02](qualification/fcq-02/README.md) for the six-service transaction rehearsal and hosted QA procedure.
For FC-R2, see the [required-read contract](required-read.md). Its reference cases run in `npm test`. FC-R3 adds an opt-in installed example. Use their recorded source revisions for historical comparisons.

## Installed package checks

Run this integration test when changing the cache lowerer, its runtime or the candidate Pulse toolchain. It checks explicit grants, Wasm import signatures, deadlines and ownership without an account or deployment. The faster `npm run test:contract` links Pulse source contracts and exercises lowering only.

## Prepare a trusted candidate

Use Linux with tar, Node 24.18.0, npm 11 and Git. Start in fastly-cache. Use a clean sibling Pulse checkout at `a6fdb964c6252899a600522569d37d6555634cd3`. The candidate still identifies itself as RC.1, so installing a matching version from npm would select different code.

```sh
set -eu
work=$(mktemp -d)
(
  cd ../pulse
  node scripts/pnpm-toolchain.cjs --install --version 12.4.2
  export PATH="$PWD/.validation-tools/pnpm/bin:$PATH"
  pnpm install --frozen-lockfile --ignore-scripts
  node scripts/pack-release.cjs --out "$work/pulse"
)
node test/installed.mjs "$work/pulse" "$work/results"
```

If the Pulse pack already exists, run just the last command with that directory and a fresh results path. Use only artifacts from a reviewed build. The compiler executes package builders as trusted code. npm can fetch unrelated third-party dependencies. With a warm npm cache, set `npm_config_offline=true` to repeat the test offline.

## What the test checks

- Pack this repository and install every Pulse tarball, including the contracts peer, in a new temporary project. npm overrides keep transitive references on those exact files. Reject extra Pulse installations, symlinks, mismatched versions, or any change to installed package bytes before or after the builds.
- Resolve contracts from the installed cache builder and the compiler from the installed CLI. Build each example from a clean output directory with a 1,000 ms request budget. The examples are copied from this checkout because they are excluded from the tarball.
- Verify each Wasm module and replay its CLI report. The receipt records package hashes, resolver paths, build results and rejected cases. Each case retains its handler, config and either a diagnostic or the binary, manifest, imports and report.

## FC-R3 · One verified origin read

Use the trusted candidate procedure above with [Pulse #689](https://github.com/pulse-compute/pulse/pull/689) at `c25375e420e573744516daf61630b3bb16eb3348` or a compatible provider. Replace its final command with the following one. Set `PULSE_VICEROY_BIN` to a local Viceroy executable before running to include real loopback transactions. Leave it unset for the deterministic suite.

```sh
node test/installed.mjs "$work/pulse" "$work/results" --required-read
```

The [opt-in consumer](../examples/required-origin.ts) shares one guarded S3 `getText` across an owner miss, a cache bypass and a live waiter timeout or skip. A waiter never fills. The public fixture requires the exact eight bytes of a single immutable revision, uses synthetic admission and capacity values, and checks the winning revision again before disclosure. A failed insert can leave publication uncertain. The reader may still serve the verified origin value after the final check. The strict and optional controls keep their existing behavior.

The [build](boundary/build-read.mjs) keeps the 150 ms wait cap, 250 ms reserve and 20 s request deadline. It uses a 200 ms origin timeout, 20 ms verification, 60 ms final checks, 20 ms response and 50 ms extra for owner settlement. These are test allocations. Measure route costs and enforce capacity before adoption. With this profile, a non-owner with exactly 300 ms left must stop. One nanosecond more can admit a GET. Signing spends the same origin timeout.

- `required-origin.json` records raw host events and timings from real Wasm with simulated stores, time and transport. The suite checks the [FC-R2 decisions](required-read.mjs) against actual send attempts, path, mutation order, status, body and completion. Clock samples use nanoseconds and select ticks use milliseconds. The six original time cases should return 200, 200, 503, 503, 503 and 504, with one GET in each of the first two. One owner and 32 independent timeout invocations model the 33 GET upper bound and one fill. These calls run separately.
- `receipt.json` records the module hashes and optional loopback results under `requiredOrigin`. Viceroy runs with a 1,500 ms origin timeout so the fixture can hold the owner past the waiter cutoff. The server counts signed HTTP requests for a delayed owner with two followers, an invalid owner result followed by recovery, and an early handoff. Each case ends with a warm probe requiring zero additional GETs.

For focused development with an existing clean, independently installed consumer, run the following commands from this checkout with a new temporary directory. The driver links only that consumer's installed dependencies. Do not use a workspace installation.

```sh
run=$(mktemp -d)
node test/boundary/build-read.mjs "$CONSUMER" "$run/deterministic"
node test/boundary/required-read.mjs "$run/deterministic" > "$run/required-origin.json"
node test/boundary/build-read.mjs "$CONSUMER" "$run/local" loopback
node test/boundary/loopback-read.mjs "$run/local"
```

This is local qualification only. Hosted capacity, cancellation and per-application integration remain open.

## Bounded cache decision · 19 December 2026

This section records the earlier 150 ms build. Use the RC.2 profile matrix above for the current package.
The [frozen candidate](qualification/fcq-00/README.md) at Pulse `acc87dcc` had 20 release packages.
Installing the extension left the control handler unchanged at 24,463 Wasm bytes, 12 imports
and zero cache grants. Repeat the isolation check below when the candidate changes.

The original build used a 150 ms wait and 250 ms reserve. A follower that times out drops its waiter.
Optional data can be omitted. A required value remains unavailable (503). Neither outcome
authorizes a second fill or proves a policy denial.

- FCQ-03H's fresh hosted deployment matched application behavior in 18 of 24 trials.
  Four trials had follower timeouts. Two failed on the owner or before lookup. No revoked
  reader received protected bytes. These diagnostic counts do not measure production frequency.
- FCQ-03I recovered a 225 ms owner delay locally with a 300 ms cap. Both caps expired at
  400 ms. No hosted comparison ran. Keep the diagnostic archived.
- Reopen tuning for a concrete workload with measured follower expiry and a latency budget,
  or when hosted support becomes a release requirement. Retain the paired qualification
  criteria for any support claim. Escalate disclosure, duplicate fills, late acquisition
  or broken cleanup independently of tuning.

## Cache-free isolation

The full run includes this check. To compare two trusted Pulse packs independently of the transaction tests, run from this repository with fresh output directories.

```sh
node --test test/isolation.test.mjs
node test/installed.mjs "$BEFORE_PACK" "$work/before" --isolation-only
node test/installed.mjs "$AFTER_PACK" "$work/after" --isolation-only
cmp "$work/before/isolation.json" "$work/after/isolation.json"
```

Each run installs two independent projects with the same basename. The first uses the 20 Pulse release tarballs alone and must fail to resolve the cache package. The second adds the standalone tarball. The [isolation checks](isolation.mjs) reject release inventory drift, cache dependency declarations and any other change to the locked dependency graph. Retain both locks and the receipt, which identifies the packs by hash.

| Control | Input | Required result |
| --- | --- | --- |
| `absent` | Cache-free handler without the package | No extension grant, use site, audit or cache function. The explicit 1 s deadline accounts for select and clock among 12 imports. |
| `plain` | Identical handler with the package installed | Byte-identical source, config, plan, final Wasm, manifest and ordered import signatures. Equal report content after accounting for measured build times. |
| `unused` | Import all four reader profiles, fill and cancel without using them | Same plan apart from source and plan digests. The only allowed Wasm difference is the embedded UTF-16 plan digest. The same grant and import exclusions apply. |

The CLI validates each raw report. The test checks the digest on its JSON replay before excluding the measured total, compilation, stage and compiler durations and their dependent evidence digest. It compares every other field for the identical-source pair. Both raw and replayed reports stay in their control directories. `isolation.json` records the stable comparison, while `receipt.json` keeps per-build hashes. A changed comparison across revisions needs investigation before making an isolation claim. The focused run omits the admission, fault and Viceroy scenarios.

## Admission matrix

| Case | Expected result |
| --- | --- |
| Optional and required examples | Each profile has a separate lookup + fill grant that permits two contributions and 25 imports, including nine cache functions. |
| Cancel a miss | The lookup + cancel grant permits 23 imports. The unused fill import adds neither transaction insertion nor body abandonment. |
| Swapped profile pins, missing pin, one changed hex digit, old bounded fixture pin, fill grant on the cancel handler, missing request deadline | Exit 3 with `PULSE_HOST_EXTENSION_BINDING`. |
| Node Native | Exit 3 with `PULSE_PROVIDER_CAPABILITY_UNSUPPORTED` for `host.extension`. |
| Direct calls to all four installed JavaScript exports | Throw `PULSE_HOST_EXTENSION_TARGET`. |

Rejected builds can leave a canonical compiler intermediate. The check rejects cache imports in that intermediate, any other Wasm output and any final Fastly Native manifest.

The [packed contract test](contract.test.mjs) checks all four operation sets for each lookup profile against independent literals. Lookup uses the host transaction cancellation import for cleanup even when the public cancel operation is unused. A change to the selected set, ABI, runtime or owner requires a fresh [contribution review](https://github.com/pulse-compute/pulse/blob/fdfbd339569bc7dd447a98ab7f9ec6d1f8e5bb62/docs/contributing/package-lowerer-contract.md#host-extension-contribution-v1). Never refresh the literals automatically.

[The import check](wasm-imports.mjs) runs in a separate Node process with experimental Wasm type reflection. It compares module, name, kind, multiplicity, parameter types and result types with an independent table. The test also checks the manifest and replayed host audit against those observed signatures. The controls use different application source, so their embedded plan identities can differ.

## Runtime boundary

The same command runs [the boundary cases](boundary/cases.cjs) inside the temporary consumer, before the final package verification. The worker executes the optional, required and cancel binaries from the CLI and compares their hashes with the admission receipt. The [mock host](boundary/host.cjs) injects a monotonic clock and cache handles. It delegates other operations to the installed provider's test host. The report in `boundary.json` records the Wasm hashes, host calls, clock inputs in nanoseconds, select timeouts in milliseconds, deliveries and responses.

Two additional test-only builds of [the handler](boundary/handler.ts) use a [separate reviewed grant](boundary/probe.cjs) for lookup, fill and cancel. They depend on internal test hooks in the packed provider. They reuse an otherwise idle counter to observe acceptance and closure without exporting tickets or claims. Both builds stay outside the npm package.

- The lookup cutoff is the earlier of start + the selected cap and original request deadline − 250 ms. Dispatch spends that allowance. The driver floors the remaining wait to whole milliseconds, skips a sub-tick wait and refuses a second wait. An empty wake ends the wait. Readiness exactly at the cutoff is late.
- A live soft timeout delivers once. Expiry or a failed or regressing clock suppresses late results and yields one 504. A synchronous host call can outlast the wait cap or even the request deadline. A successful publication may therefore coexist with a 504. The driver cannot interrupt the call or undo the write.
- A miss carries a one-use reference across a backend await. A different key or a copy of its text leaves the original right intact. Fill and cancel consume it. The test checks generated driver order (revoke before dispose), closed guest state and the package's observed host calls separately. Explicit cancellation precedes the response. Normal disposal cancels and closes an unspent transaction before downstream send, even attempting close when cancellation fails.
- The replay probe deliberately tries to settle an already consumed ticket inside a trusted test hook. Both plans reject it at stage 171. In this candidate the cache-only plan sends 500. The plan containing a fetch restores the original settlement's saved error state and sends the original result once. Neither replay path calls the backend. This HTTP difference is an observation about internal instrumentation. The contract under test is one accepted delivery at most.

## Local Viceroy run

Set `PULSE_VICEROY_BIN` to a trusted Viceroy executable for a full run. The [trace reader](transactions/trace.cjs) targets the request-scoped ABI output of Viceroy 0.22.0 on Linux x64. Changes to the trace format require review.

```sh
PULSE_VICEROY_BIN=/absolute/path/to/viceroy node test/installed.mjs "$work/pulse" "$work/with-recovery"
```

The injected trap leaves an acquired owner with no observed guest cancellation, close or send. A fresh instance can proceed. With Viceroy enabled, one local process also serves a trap (engine 500), a same-key fill (200) and a warm hit (200). Without the executable the receipt marks this local recovery check as skipped. A trap does not guarantee guest finalization. The engine 500 alone cannot establish guest cleanup.

### Transaction matrix

The same Viceroy command runs [12 scenarios](transactions/transactions.cjs) with 35 HTTP requests in addition to trap recovery. Each scenario starts a fresh local process. All requests within it share one key and process. The runner verifies status, body, request-scoped cache operations, host state and exactly one downstream send. It saves the engine identity, Wasm hashes, observed waits and responses in `transactions.json`. With no executable the receipt marks the matrix as skipped.

| Scenario | What establishes the result |
| --- | --- |
| Original optional and required CLI binaries | Cold ownership and one insertion followed by a warm, usable read. The HTTP bodies alone would look identical. |
| Cancellation | The original cancel handler can cancel two successive misses. The three-operation probe also cancels, rejects reuse, fills in a new invocation and reads the warm value. |
| No room to wait | [Skip builds](transactions/variants.mjs) use unchanged example source with a 250 ms request budget. The reserve consumes the budget. No lookup or select occurs. Optional returns 200 `Home`, required returns 503 `Unavailable`. |
| Owner publishes | Both followers enter select while the owner holds the miss. After release they read the published value. The final request is a hit. |
| Waiters time out | Both finish before release. Each drops only its pending handle and uses the same fallback as a skip. The owner can still fill and the warm read succeeds. |
| Origin fails | The origin responds 503. Disposal cancels and closes the unspent claim before the owner sends 503. Exactly one follower gets a new miss and fills. The other follower and warm request read the value. |

The last three scenarios run for both examples with a 1,000 ms budget. The [gated builds](transactions/variants.mjs) add a loopback fetch only on the owner's miss. They keep the key, grant, fallback branches, profile-specific wait cap and 250 ms reserve. The import audit allows the extra backend functions only in these builds. The gate waits for both followers' cache select entries. For timeout it also waits for their responses. The trace records line numbers around release to verify overlap without a fixed sleep. The wait's `ticks` value is the requested timeout in milliseconds. Scheduling and actual elapsed time can differ.

### Uncertain writes

The deterministic host injects failed insertion, failed body write and a lost acknowledgement after publication. The diagnostic handler reports `insert/unknown` or `write/unknown`. Both original examples send 503 and make one insertion attempt with no retry. In the acknowledgement case the host has already stored the bytes. Additional guest checks verify no claim for a skip, timeout or follower hit. A former waiter can fill only after acquiring a miss.

These fault injections run without Viceroy. The local engine exercises real transactions separately. Neither suite measures hosted contention or qualifies a release.

### Hosted timing review

The [offline review](qualification/README.md) classifies the ten historical misses and pins the paired retest. It requires no hosted credentials.

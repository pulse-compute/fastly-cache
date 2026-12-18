# Installed Fastly Native consumer

Run this integration test when changing the cache lowerer, its runtime or the candidate Pulse toolchain. It checks explicit grants, Wasm import signatures, deadlines and ownership without an account or deployment. The faster `npm run test:contract` links Pulse source contracts and exercises lowering only.

## Prepare a trusted candidate

Use Linux with tar, Node 24.18.0, npm 11 and Git. Start in fastly-cache. Use a clean sibling Pulse checkout at `fdfbd339569bc7dd447a98ab7f9ec6d1f8e5bb62` for the initial comparison. The candidate still identifies itself as RC.1, so installing a matching version from npm would select different code.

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

## Admission matrix

| Case | Expected result |
| --- | --- |
| Optional and required examples | The fixed lookup + fill grant permits two contributions and 25 imports, including nine cache functions. |
| Cancel a miss | The lookup + cancel grant permits 23 imports. The unused fill import adds neither transaction insertion nor body abandonment. |
| Plain handler and the same handler with all three cache exports imported but unused | Both compile without a grant, with 12 baseline imports and zero cache functions or contributions. The deadline uses select and clock in both builds. |
| Missing pin, one changed hex digit, old bounded fixture pin, fill grant on the cancel handler, missing request deadline | Exit 3 with `PULSE_HOST_EXTENSION_BINDING`. |
| Node Native | Exit 3 with `PULSE_PROVIDER_CAPABILITY_UNSUPPORTED` for `host.extension`. |
| Direct calls to all three installed JavaScript exports | Throw `PULSE_HOST_EXTENSION_TARGET`. |

Rejected builds can leave a canonical compiler intermediate. The check rejects cache imports in that intermediate, any other Wasm output and any final Fastly Native manifest.

The [reviewed literals](admission.mjs) cover two distinct operation sets under `pulse.fastly-cache`. Both include the lookup wait cap of 150 ms and continuation reserve of 250 ms. Lookup uses the host transaction cancellation import for cleanup even when the public cancel operation is unused. A change to the selected set, ABI, runtime or owner requires a fresh [contribution review](https://github.com/pulse-compute/pulse/blob/fdfbd339569bc7dd447a98ab7f9ec6d1f8e5bb62/docs/contributing/package-lowerer-contract.md#host-extension-contribution-v1). Never refresh the literals automatically.

[The import check](wasm-imports.mjs) runs in a separate Node process with experimental Wasm type reflection. It compares module, name, kind, multiplicity, parameter types and result types with an independent table. The test also checks the manifest and replayed host audit against those observed signatures. The controls use different application source, so their embedded plan identities can differ.

## Runtime boundary

The same command runs [the boundary cases](boundary/cases.cjs) inside the temporary consumer, before the final package verification. The worker executes the optional, required and cancel binaries from the CLI and compares their hashes with the admission receipt. The [mock host](boundary/host.cjs) injects a monotonic clock and cache handles. It delegates other operations to the installed provider's test host. The report in `boundary.json` records the Wasm hashes, host calls, clock inputs in nanoseconds, select timeouts in milliseconds, deliveries and responses.

Two additional test-only builds of [the handler](boundary/handler.ts) use a [separate reviewed grant](boundary/probe.cjs) for lookup, fill and cancel. They depend on internal test hooks in the packed provider. They reuse an otherwise idle counter to observe acceptance and closure without exporting tickets or claims. Both builds stay outside the npm package.

- The lookup cutoff is the earlier of start + 150 ms and original request deadline − 250 ms. Dispatch spends that allowance. The driver floors the remaining wait to whole milliseconds, skips a sub-tick wait and refuses a second wait. An empty wake ends the wait. Readiness exactly at the cutoff is late.
- A live soft timeout delivers once. Expiry or a failed or regressing clock suppresses late results and yields one 504. A synchronous host call can outlast the wait cap or even the request deadline. A successful publication may therefore coexist with a 504. The driver cannot interrupt the call or undo the write.
- A miss carries a one-use reference across a backend await. A different key or a copy of its text leaves the original right intact. Fill and cancel consume it. The test checks generated driver order (revoke before dispose), closed guest state and the package's observed host calls separately. Explicit cancellation precedes the response. Normal disposal cancels and closes an unspent transaction after the response, even attempting close when cancellation fails.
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
| Origin fails | The origin responds 503. The owner sends 503 with an unspent claim, then disposal cancels and closes it. Exactly one follower gets a new miss and fills. The other follower and warm request read the value. |

The last three scenarios run for both examples with a 1,000 ms budget. The [gated builds](transactions/variants.mjs) add a loopback fetch only on the owner's miss. They keep the key, grant, fallback branches, 150 ms wait cap and 250 ms reserve. The import audit allows the extra backend functions only in these builds. The gate waits for both followers' cache select entries. For timeout it also waits for their responses. The trace records line numbers around release to verify overlap without a fixed sleep. The wait's `ticks` value is the requested timeout in milliseconds. Scheduling and actual elapsed time can differ.

### Uncertain writes

The deterministic host injects failed insertion, failed body write and a lost acknowledgement after publication. The diagnostic handler reports `insert/unknown` or `write/unknown`. Both original examples send 503 and make one insertion attempt with no retry. In the acknowledgement case the host has already stored the bytes. Additional guest checks verify no claim for a skip, timeout or follower hit. A former waiter can fill only after acquiring a miss.

These fault injections run without Viceroy. The local engine exercises real transactions separately. Neither suite measures hosted contention or qualifies a release.

### Hosted timing review

The [offline review](qualification/README.md) classifies the ten historical misses and pins the paired retest. It requires no hosted credentials.

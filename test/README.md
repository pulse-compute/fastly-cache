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

### Local trap recovery

Set `PULSE_VICEROY_BIN` to a trusted Viceroy executable for a full run. The initial comparison used Viceroy 0.22.0 on Linux x64.

```sh
PULSE_VICEROY_BIN=/absolute/path/to/viceroy node test/installed.mjs "$work/pulse" "$work/with-recovery"
```

The injected trap leaves an acquired owner with no observed guest cancellation, close or send. A fresh instance can proceed. With Viceroy enabled, one local process also serves a trap (engine 500), a same-key fill (200) and a warm hit (200). Without the executable the receipt marks this local recovery check as skipped. A trap does not guarantee guest finalization. Local recovery leaves hosted recovery and contention unqualified.

# Installed Fastly Native consumer

Run this integration test when changing the cache lowerer, its runtime or the candidate Pulse toolchain. It checks explicit grants and the exact Wasm import signatures without an account or deployment. The faster `npm run test:contract` links Pulse source contracts and exercises lowering only.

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

These checks cover compilation and admission. Runtime contention, cleanup and hosted qualification require separate tests.

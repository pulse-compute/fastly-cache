# Installed Fastly Native consumer

Run this integration test when changing the cache lowerer, its runtime or the candidate Pulse toolchain. It builds the optional and required examples without an account or deployment. The faster `npm run test:contract` links Pulse source contracts and exercises lowering only.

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
- Verify both Wasm modules, match each binary to its Native manifest and replay its CLI report. Check the standalone owner, selected operations and fixed contribution pin. Keep the package hashes, paths, consumer lockfile, config, binaries, manifests and reports under the results directory. A failed run retains the first diagnostic when available.

The test literal covers only `pulse.fastly-cache` lookup and fill, including the 150 ms wait cap and 250 ms continuation reserve. Lookup uses the host transaction cancellation import for cleanup even though neither example calls the public cancel operation. A change to the selected set, ABI, runtime or owner requires a fresh [contribution review](https://github.com/pulse-compute/pulse/blob/fdfbd339569bc7dd447a98ab7f9ec6d1f8e5bb62/docs/contributing/package-lowerer-contract.md#host-extension-contribution-v1). Never copy a grant from the private fixtures or refresh the literal automatically.

This test establishes build compatibility. Runtime behavior under contention, negative grant tests, complete import signature checks and hosted qualification are separate.

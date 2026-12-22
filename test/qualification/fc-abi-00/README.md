# FC-ABI-00 · Core Cache control

On 2026-12-22 two independent installed runs produced the same [inventory](baseline.json). Both unchanged readers passed. The package implements **9 of 18 adjusted calls (50%)** and **9 of 29 full calls (31.0%)**. This local run makes no claim about hosted qualification.

| Installed reader | Wait cap | Reserve | Request budget | Wasm bytes | Imports | Core calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `lookup` | 150 ms | 250 ms | 1,000 ms | 34,775 | 25 | 9 |
| `lookupRequired` | 1,000 ms | 250 ms | 4,000 ms | 34,580 | 25 | 9 |

Both binaries import the same nine calls. The installed suite passed 70 controlled boundary cases, nine rejected builds, trap recovery and 35 requests across 12 Viceroy transaction scenarios. At the simulated 755.6278 ms sibling delay the required reader returned `Featured`. At its exact 1,000 ms cutoff it returned HTTP 503. These are deterministic boundary checks, separate from the real engine traces.

## How to read the inventory

- `builds` maps each final Wasm to its size, hash and `importSet`. Identical sets share the first build's label. `importSets` lists all names by module. Only `fastly_cache` counts. The same name in HTTP body I/O, HTTP Cache, purge, provider readiness or another module adds no credit.
- `scenarios` records each request as an outcome, status and body. `callsByPath` holds the observed sequence for that outcome. `summary.exercised` reverses the mapping. Both readers exercise cold inserts and warm hits. Their gated variants exercise `close_busy` on follower timeout and cancellation on owner failure. The standalone cancel handler also cancels twice. Instrumented guests earn no credit. Passive controls import no Core calls.
- `summary.excluded` removes ten replacement operations and synchronous `transaction_lookup` from the adjusted denominator only. `lookup`, `insert` and `transaction_insert_and_stream_back` remain in scope for counting but are deferred. The six planned calls have no baseline credit.
- `options` records the pinned source's selection separately. Lookup and full-body read use zero masks. Transactional insert sets the length bit (64) and supplies required maximum age. The installed host fixture checks lookup and insert masks and a 30 s maximum age. No option changes the hostcall count.
- `grants` preserves all eight reviewed sets. Installed admission checks the matching grant and signatures. `tests` includes rejection codes, selected wait checks and recovery output. Raw timing, absolute paths and follower ordering are omitted from the normalized comparison.

## Reproduce

Run the offline regression suite from this repository with Node 24.

```sh
node --test test/qualification/fc-abi-00/inventory.test.mjs
```

For a full regeneration, start with clean Git clones of [fastly-cache](https://github.com/pulse-compute/fastly-cache/commit/415d42b575b591d1f930a88d6d89f26d99d8f533), [Pulse](https://github.com/pulse-compute/pulse/commit/6baa703cc1a31aa8df58688506ef6f005286d46c) and [Viceroy](https://github.com/fastly/Viceroy/blob/37aca793446b1a1cc572a66118e75577b4d61406/wasm_abi/compute-at-edge-abi/cache.witx) containing the pinned commits. Use this branch for the inventory code. Set `PULSE_REPO` and `VICEROY_REPO` to the respective clone paths and `PULSE_VICEROY_BIN` to the local executable. The ABI source pin and engine version are separate. This run used Linux x64, Node 24.18.0, npm 11.21.3, pnpm 12.4.2 and Viceroy 0.22.0. The Pulse source carries RC.1 version labels. Use the source build to reproduce these bytes.

```bash
set -eu
work=$(mktemp -d)
suite=test/qualification/fc-abi-00
export PULSE_VICEROY_BIN="${PULSE_VICEROY_BIN:?set an absolute path}"
git worktree add --detach "$work/cache" 415d42b575b591d1f930a88d6d89f26d99d8f533
git -C "$PULSE_REPO" worktree add --detach "$work/pulse" 6baa703cc1a31aa8df58688506ef6f005286d46c
git -C "$VICEROY_REPO" show 37aca793446b1a1cc572a66118e75577b4d61406:wasm_abi/compute-at-edge-abi/cache.witx > "$work/cache.witx"
(
  cd "$work/pulse"
  pnpm install --frozen-lockfile --ignore-scripts
  node scripts/pack-release.cjs --out "$work/packs"
)
node "$work/cache/test/installed.mjs" "$work/packs" "$work/results" > "$work/installed.log"
node "$suite/capture.mjs" "$work/results" "$work/cache.witx" > "$work/inventory.json"
diff -u "$suite/baseline.json" "$work/inventory.json"
git worktree remove "$work/cache"
git -C "$PULSE_REPO" worktree remove "$work/pulse"
```

The installed suite validates package bytes, signatures, grants, final Wasm and observable responses before producing a passing receipt. Capture checks the pinned manifest and ABI digests, reads actual Wasm imports, binds request traces to those binaries and rejects missing, extra or duplicate Core entries. The final diff also catches size, toolchain and package changes. Keep the results directory for investigation on drift. The checked-in inventory is the original control for subsequent tickets.

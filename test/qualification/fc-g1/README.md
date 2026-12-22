# FC-G1 · Installed candidate after the deadline fix

**Local package replay passed.** This pins the inputs for reader and cleanup tests. The package remains experimental. The [decision table](../support.md) and [paired retest](../README.md) still apply. The historical score remains 170/180. There is no new hosted score or publication approval.

## Candidate identity

Use [pins.json](pins.json) for full Git objects and SHA-256 digests. The RC.1 version is shared by distinct payloads.

- [Pulse #690](https://github.com/pulse-compute/pulse/pull/690) merged at `771db6d9`. The official [terminal qualification run](https://github.com/pulse-compute/pulse/actions/runs/50922020959) produced [artifact 17488164745](https://github.com/pulse-compute/pulse/actions/runs/50922020959/artifacts/17488164745) on clean head `7ff11e9f`. Both commits have Git tree `57d6bc41`. We matched the downloaded ZIP digest, installed receipt, source catalog, v3 pack manifest and all 20 tarballs. This is a CI build of the merged tree. No registry release is implied.
- Compared with the spike, 18 Pulse archives matched exactly. The CLI changed the project configuration reference and two schema copies. The Fastly provider changed only `native-platform-capabilities.js`. Its unpacked payload matches the earlier diagnostic repair.
- The cache baseline `409eac4c` and [#13](https://github.com/pulse-compute/fastly-cache/pull/13) merge `3c3c1741` yield the same npm archive as [FCQ-00](../fcq-00/freeze.json). G0 affected only test material. The original freeze and offline verification result are unchanged.
- Clean npm installs used the spike's third-party resolutions with the official Pulse integrities. The offline environment lacked registry metadata for a fresh dependency resolution. The opt-in lock path uses `npm ci --offline`, verifies the pinned manifest and locks, and retains the normal installed-file and isolation checks. Without `FASTLY_CACHE_LOCKS` the existing install path is unchanged.

## Local evidence

| Control | Result |
|---|---|
| 54 composition builds | All emitted. The previous 52 successes matched the spike. The two formerly failing direct deadline cases matched the repaired provider. |
| Timed and untimed mounts, text and JSON body reads, fetch and configuration | Six matches. The timed mount and direct echoes retained the clock without requiring an unused select. Viceroy returned the expected 200 and 404 for each. Body and fetch retained read and select. |
| Independent extensions | Both own-grant builds matched their respective single-owner outputs with both packages installed. The cache imported nine cache functions and health imported one backend function. Unused installs matched their bare controls. |
| Negative controls | 20 binding failures, two unsupported targets and two unsupported JavaScript plans. No final Wasm emitted. |
| Independent installed harness | 61 boundary cases, 73 guarded-read scenarios and 12 local Viceroy transactions passed. |
| Historical inputs | Both applications and both diagnostic probes matched FCQ-00 byte for byte at 1 s and 2 s. Handler, configuration and probe source hashes matched too. |

The 62 successful controls matched their reference Wasm. The replay checks the import list against the manifest, reflects function signatures, audits the active policy and compares the complete ABI to the reviewed capture. Grants are scoped to the operation set. The health control exercises a separate service owner. Mixed ownership remains outside this result.

## Verify and reproduce

The private replay contains the synthetic fixtures, captures and Linux x64 dependency blobs. The repository records hashes only. Use an unmodified extract as `REPLAY`. From this checkout, run the read-only verifier before running any scripts from the extract.

```sh
node test/qualification/fc-g1/verify.cjs "$REPLAY"
```

This checks the pinned inventory, including the source, configs, raw Wasm, grants and reports, and cross-checks both CI receipts and the historical guest hashes. It does not execute the supplied code. Ordinary CI runs the verifier's fixture tests without the private archive.

To reproduce, follow the extract's README with the versions in the pins. The full rebuild uses four clean installations. The installed harness can also be run independently with a writable copy of the dependency cache.

```sh
work=$(mktemp -d)
cp -R "$REPLAY/npm-cache" "$work/cache"
FASTLY_CACHE_LOCKS="$REPLAY/locks" npm_config_cache="$work/cache" npm_config_offline=true \
  PULSE_VICEROY_BIN=/absolute/path/to/viceroy \
  node test/installed.mjs "$REPLAY/bundle/packages" "$work/results" --required-read
```

Keep the original evidence intact. A changed index, package, lock, policy or guest requires review before the new inputs can be used for qualification.

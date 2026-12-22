# FC-ABI-01 · Host support and opt-in contract

**Decision · 2026-12-22.** Proceed with the five getters and the conditional update. Hosted Compute linked and executed all six. Viceroy 0.22.0 linked all six and returned unsupported for two getters. No change to Pulse's returning contract appears necessary for the proposed declarations. This ticket adds no package exports or implementation credit. The [installed baseline](../fc-abi-00/README.md) remains 9/18 adjusted and 9/29 full.

## Host matrix

The [same 7,724-byte guest](probe.as.ts) ran locally and on one newly created Compute service. Each trial used private synthetic keys and five transactions in a single request. Two cold lookups seeded separate objects. One read checked a known fresh object. The expired lookup tested update eligibility and the last lookup checked the result. The guest never delivers stale bytes. Four HTTP 500 responses during service propagation preceded readiness. All three scored requests completed. The controller verified the activated package and retirement of the service. No backend, store or production route was involved.

| Core call | Viceroy miss | Viceroy found | Hosted miss | Hosted found | Calls local / hosted |
| --- | --- | --- | --- | --- | ---: |
| `get_age_ns` | absent | u64 ns | absent | u64 ns, 2–3 ms fresh, 2,001–2,003 ms expired | 5 / 15 |
| `get_max_age_ns` | absent | 60 s or 1 s | absent | 60 s or 1 s | 5 / 15 |
| `get_hits` | unsupported | unsupported | absent | u64 count, 1 then 2 | 5 / 15 |
| `get_stale_while_revalidate_ns` | unsupported | unsupported | absent | u64 ns, **0** or 120 s | 5 / 15 |
| `get_user_metadata` | absent | UTF-8 record | absent | `v1:r1`, then `v1:r1:renewed` on success | 5 / 15 |
| `transaction_update` | skipped | owner OK | skipped | two owners OK, one non-owner skipped | 1 / 2 |

The [recorded results](evidence.json) retain every return status and typed output. The first tuple element is the Fastly status. Success (0) carries decimal unsigned 64-bit strings or the exact synthetic metadata. Update returns status only. Unsupported (5) and absent (10) have no value. A missing operation property means no invocation. Hit count is a host measurement, independent of request hit rate.

The insert sets initial age to 2 s, maximum age to 1 s and stale-while-revalidate to 120 s. Viceroy and two hosted trials returned state 15 (FOUND, USABLE, STALE, MUST_INSERT_OR_UPDATE). One metadata update reset the maximum age to 60 s on each owner. The next read saw state 3, renewed metadata and the original `Featured` body. The third hosted trial returned state 7 twice. It neither updated nor served the stale entry. The reason ownership varied is unknown. Even a synthetic expired object can be a non-owner. Never infer a write obligation from age.

The local runner cross-checks the real engine's request trace, including handle close and the exact mutation sequence. Hosted evidence comes from guest return values and follow-up reads. This is a capability check. Contention, policy changes, failure cleanup and end-to-end refresh qualification belong to FC-ABI-05/06.

## Named builds

[Proposed declarations](contract.mjs) are test-only. The installed contract test exercises scalar fields, producer references, wait profiles and grant separation with the Pulse carrier. A declaration test does not confer execution permission. The names below describe the intended completed sprint API.

| Called exports | Canonical operation | Selection |
| --- | --- | --- |
| `lookup`, `lookupRequired` | lookup | Original text reader. No new fields, options or imports. |
| `inspect`, `inspectRequired` | lookup | Read measurements on a normal hit before closing the handle. Preserve the original miss and settlement rules. |
| `lookupForRefresh`, `lookupRequiredForRefresh` | lookup | Also allow a `revalidate` result with a held claim and proof, without stale text. |
| `fillWithMetadata` | fill | Add revision, validator and stale-window inputs to the ordinary fill. Use transaction insert options. |
| `refresh` | refresh | Add only `transaction_update`. Require a matching refresh-capable lookup in the same build. |

- Select one lookup name and one fill shape per build. Keep the canonical lookup producer for key-bound claims and existing cancellation. All profiles retain a single lookup, 150 or 1,000 ms cap, 250 ms reserve, the 4,096-byte body ceiling and 1–300 s TTL. Required readers retain the 4 s request budget.
- Add age, maximum age and remaining freshness in FC-ABI-02, then hit count and stale window in 03 and metadata in 04. Selected readings are flat scalar fields. Represent unsigned nanoseconds and counts as decimal strings and use an empty string for unavailable. Compute remaining freshness with saturating u64 subtraction before conversion. A missing getter result never changes transaction state or suppresses delivery of an otherwise eligible hit.
- Use a versioned proof bounded to 256 UTF-8 bytes. Both revision and validator must be present and valid. Otherwise expose empty proof fields and disallow refresh. Ordinary fills remain unchanged. The short strings used by the probe exercise raw option transport only.
- An owner with a found object must capture proof before transferring the claim. Only a validated, matching revision and validator with fresh permission and budget may dispatch refresh. Retain the original proof in the held slot and compare against current authority inputs. Reject mixing ordinary claims into refresh at lowering and consumption. Consume once. Changed content takes the eligible fill path under the correct key. Cancel an obsolete or ineligible claim before dispatch. After an indeterminate dispatch report unknown, close and never retry.
- Select imports by reachable named operations. The original eight grants remain unchanged. Each new wait profile, operation set, option shape or implementation digest requires its own reviewed grant and installed replay. Issue the actual pins with the implementations. Do not repurpose an old grant. A full inspection build with fill uses 14 Core calls. Adding refresh raises that to 15.
- Both tested hosts instantiated the combined guest. Independently removing each candidate binding at the WebAssembly linker produced a link error before guest execution. A host missing a symbol needs a build omitting it. A host that links but returns unsupported can use the unavailable field path. Preserve numeric zero. Never silently select JavaScript.

## Replay

Run the evidence tests with Node 24. To repeat the real local check, use the same AssemblyScript 0.28.18 compiler as the pinned Pulse pack and Viceroy 0.22.0. Set `ASC_JS` to the compiler's absolute `bin/asc.js` path. Choose a fresh private output directory outside the repository.

```sh
suite=test/qualification/fc-abi-01
node --test "$suite/matrix.test.mjs"
PULSE_SOURCE=/absolute/path/to/pulse npm run test:contract
node "$suite/local.mjs" "$ASC_JS" "$PULSE_VICEROY_BIN" "$run"
```

For an authorized QA run, supply `FASTLY_API_TOKEN` only to the controller. It creates and activates one billable service, samples it and retires it in a finally block. Preserve the journal until deletion is verified. On interruption repeat the controller with `retire` and the same directory. Keep the journal and raw engine logs private.

```sh
python3 -IB "$suite/hosted.py" run "$run"
node "$suite/capture.mjs" "$run" > "$run/evidence.json"
```

The capture rejects unverified retirement, changed guest bytes and missing successful update evidence. The owner count can vary. Preserve every trial. To compare ordinary consumers, build the current package against [the pinned Pulse packs](../fc-abi-00/README.md) and run the control check.

```sh
PULSE_VICEROY_BIN="$PULSE_VICEROY_BIN" node test/installed.mjs "$packs" "$run/plain"
node "$suite/ordinary.mjs" "$run/plain"
```

Both plain readers reproduced the original Wasm hashes and grants, with no added calls in cold, warm, skip or gated scenarios. The optional build was 34,775 bytes and the required build was 34,580 bytes.

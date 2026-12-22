# FC-ABI-05 · Conditional refresh

One temporary service ran two versions. The [sanitized evidence](evidence.json) separates the installed application from the instrumented experiment. All 15 selected Core calls appear in the installed reader. The adjusted 15/18 and full 15/29 counts describe implemented coverage. The cross-POP decision belongs to FC-ABI-06.

The evidence records the installed tarball hash. The hosted required reader and the final installed reader have identical Wasm hashes. A final README correction changed the archive hash. An unpacked comparison verified identical code, manifests and declarations across all three archives.

## Hosted observations

The required reader ran as installed. One request inserted `Featured` with a one-second TTL, a 120-second stale window and the public revision and validator. After natural expiry a second request refreshed the entry. A third verified the same text, revision and validator with a 60-second maximum age, 30-second stale window and 2.621-second reported age.

For a deterministic overlap, the [diagnostic](overlap.as.ts) embeds two independent copies of the required reader's four runtime contributions. The build compares their hashes with the installed reader manifest. Test adapters supply a minimal carrier, count actual cache and body operations, and set the seed's initial age to two seconds. This lets a single Compute invocation hold a found owner open during a second Fastly transaction for the same key. This tests overlapping host transactions. Separate-client load, timing and POP comparisons remain outside this experiment.

| Hosted scenario | Owner cases | Result |
| --- | ---: | --- |
| Same-key overlap | 3/3 | State 15 owner, state 7 follower. One update, no body reads or writes by either participant. Fresh verification reads matched with ages of 2–4 ms. |
| Permission revoked during wait | 2/3 | The simulated authority withdrew permission while the lookup was pending. Both owners cancelled. |
| Explicit cancellation | 2/3 | Both owners cancelled without updating. |
| Lost acknowledgement | 3/3 | A test adapter masked a successful update after dispatch. The runtime reported unknown and closed once. Independent reads verified the committed result. |

Two initial non-owners in the middle trial bypassed. The verifier retains these attempts without counting them as owner successes. All 39 diagnostic transactions closed with zero outstanding cache, busy or body handles. The controller verified retirement of the temporary service. No production bindings, external backends or stores were used.

The installed [authority example](../../../examples/refresh.ts) also runs against a controlled config store. The fixture changes publication between the first and second reads, verifies denial on hits, misses and owners, and checks a subsequent fill under the new revision key. Fault and deadline cases run against both wait profiles. Issuing a second settlement cannot recover a consumed claim.

## Replay

Use Node 24, the same Pulse packs as FC-ABI-00, Viceroy 0.22.0 and AssemblyScript 0.28.18. Set `NODE_PATH` for the diagnostic commands to a directory containing the pinned installed Pulse packages. The installed runner clears that variable in consumer builds. Choose fresh output paths outside the repository.

```sh
suite=test/qualification/fc-abi-05
node test/installed.mjs "$packs" "$ordinary"
node test/installed.mjs "$packs" "$installed" --refresh
node "$suite/build.cjs" "$installed" "$probe" "$ASC_JS"
node "$suite/local.cjs" "$probe"
node --test "$suite/check.cases.mjs"
```

For authorized hosted QA only, pass `FASTLY_API_TOKEN` to the controller. It creates one billable Compute service, verifies each activated package, records propagation separately and retires the service in a finally block. Keep the private journal until cleanup is verified. For interruption recovery run the controller with `retire` and the same hosted directory.

```sh
python3 -IB "$suite/hosted.py" run "$hosted" "$installed" "$probe"
node "$suite/capture.mjs" "$ordinary" "$installed" "$probe" "$hosted" > "$hosted/evidence.json"
```

# FCQ-00 · Fastly cache qualification candidate

**Hosted support and publication remain on hold.** This freezes inputs for a later paired run. The historical fixture passed 170/180, with four application timing misses and six probe misses. Its uninstrumented hits leave the actual acquisition time unresolved. The standalone package has no hosted result.

## Verify offline

From a trusted checkout of fastly-cache, use Node 24 and the extracted FCQ-00 evidence. The verifier reads local bytes only. Keep the artifact directory separate from generated reports.

```sh
node --test test/qualification/review.test.cjs test/qualification/fcq-00/verify.test.cjs
node test/qualification/fcq-00/verify.cjs "$FCQ00/artifacts" > verified.json
```

Exit 0 verifies the frozen inputs and reproduces the prior hold. Exit 2 rejects the bundle. CI runs the policy and rejection tests. The full verification requires the external evidence, including the retained 180-trial plan and raw historical receipts. Use the verifier from the reviewed commit. A digest bundled with untrusted inputs cannot establish their provenance.

[freeze.json](freeze.json) pins the integrated build, the [original protocol and historical arm](../retest.json) and the [full acceptance rules](../README.md#paired-retest-after-separate-approval). SHA-256 applies to exact file bytes. The two input ZIP digests identify the source archives. Verification works on the selected, extracted artifacts.

| Arm | Pulse | Extension | What must match |
| --- | --- | --- | --- |
| Historical | beta.11 at `f7d9d655` | `@outside/bounded-cache-fixture@37.4.2` | Retained tarball, identity, grant, applications, probe sources and probes |
| Standalone | Integrated development pack at `acc87dcc` | Private `@pulse-compute/fastly-cache@0.0.0-dev.0` at `6c0a729c` | Pack manifest, catalog, 20 Pulse tarballs, independent cache tarball, lock, receipt, handler, configs, native manifests, applications, probe sources and probes |

The standalone handler changes only the fixture import. Both budgets reproduced the provisional RC2-B3 Wasm and source pins. The Pulse inputs changed. Use the integrated pack hash even though it still reports `1.0.0-rc.1`. Never resolve that label from the registry. The three-operation qualification grant differs from the smaller example grant. No peer range has been selected.

## Criteria before a support decision

- **FCQ-01** must pin a separate diagnostic build. Record request-relative dispatch, effective cutoff, readiness, select entry, wake, transfer or drop, cleanup, settle, delivery and handoff. Correlate owner publication and revocation with explicit acknowledgements. Keep diagnostic traffic, extra handshakes and keys outside scoring. Cross-request clock differences and origin receipts cannot establish a guest wait.
- **FCQ-02** must show hosted transaction behavior, contention, cancellation and recovery on isolated resources. Preserve optional omission and required 503 on skipped or exhausted waits, with no follower fallback. Verify independent refill after cancellation or interruption. Require evidence of cleanup and record limits on what can be observed after traps.
- **FCQ-03** requires separate approval and a run record binding helper sources and binaries, exact deployed identities, effective configuration, POP placement, readiness, isolated stores, cold keys and teardown. Fresh helper credentials stay outside evidence. Historical helper digests identify only the previous run. Record failed starts. Reject any unauthenticated success.
- Run each arm once in plan order across IAD and LHR at 2,000 and 1,000 ms. Keep the 150 ms cap and 250 ms reserve. Each cell needs 25 policy trials and two repetitions of each timing mode per role. Mode `4028` is revocation. Require 45/45 and 257 responses per cell, 180/180 and 1,028 responses per arm. Enforce the original prompt, slow, revocation, cancellation and interruption outcomes, warm hits, overlap witnesses, event counts and peak wake lag ≤25 ms. No pooling, replacement trials, measured retries or partial promotion.
- **Hold** on missing evidence, unproven overlap, timing misses, failed cleanup or any failed criterion. Escalate demonstrated generic deadline, lifecycle or grant violations to Pulse. Reject late transfer or delivery, duplicate sends and protected disclosure. Review ambiguous violations before making support claims. A passing run still requires peer compatibility review and separate publication approval.

Any change to candidate inputs, grant, plan, helper protocol or scored bytes requires a new reviewed freeze and complete run. Preserve this record for comparison.

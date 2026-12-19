# FCQ-02 · Standalone cache transactions

This gate exercises the [FCQ-00 applications](../fcq-00/README.md) and the separate [FCQ-01 diagnostics](../fcq-01/README.md). **Only a complete hosted run with verified teardown can satisfy FCQ-02.** A local rehearsal checks the harness. Neither run contributes trials to the FCQ-03 paired score or grants publication approval.

## Rehearse

Use Linux, Node 24.18.0, Python 3, Viceroy 0.22.0, a trusted Pulse checkout at `acc87dcc2e4b86423fcb263f5d349ed7afc14f3a` and the extracted FCQ-01 evidence. Set `PULSE_SOURCE` to that checkout, `PULSE_VICEROY_BIN` to the executable and `FCQ01` to the directory containing artifacts and results. The builder uses @fastly/js-compute 3.43.1 from the installed Pulse provider. Set `FASTLY_JS_COMPUTE` to its package directory if installed separately.

```sh
set -eu
work=$(mktemp -d)
suite=test/qualification/fcq-02
node --test "$suite/qualification.test.cjs"
node "$suite/run.cjs" local "$FCQ01" "$work/local"
node "$suite/run.cjs" review-local "$FCQ01" "$work/local"
```

Six loopback Viceroy processes run the same four pinned Native builds, authenticated JS driver and synthetic origin used for the live test. The two helpers are compiled afresh with random, run-specific authentication digests. Keep results outside the frozen bundle. CI runs the offline rejection and lifecycle tests.

## Run on an isolated QA account

The following command **creates, activates and deletes live resources**. Use an approved run and a protected QA binding for `FASTLY_API_TOKEN`. Do not put credentials in shell arguments, Git, reports or chat. The API credential is passed to the pinned Pulse controller only. The JS helpers receive no provider credential.

```sh
node "$suite/run.cjs" hosted "$FCQ01" "$work/hosted"
node "$suite/run.cjs" review-hosted "$FCQ01" "$work/hosted"
```

The controller creates one new KV store and six new Compute services. No relay, existing service or production store participates. The controller's historical role names map to a 2 s application and diagnostic (`live`, `prepared`) and a 1 s pair (`simple`, `transaction`). The driver and origin are the other two services. The identity records exact role, source, grant, helper and Wasm hashes. Before and after snapshots check version, domains, backends and package identity. Use the private resources journal only for this run.

The runner attempts retirement on partial deployment, measurement failure and normal exit. If a process is killed or retirement fails, keep the original directory private. Verify its service and store IDs against the creation record. Run the same pinned controller's `retire` operation against that directory only, then verify deactivation, absence and an empty deleted store. The controller checks ownership and refuses unexpected keys. An interrupted or incomplete run remains on hold.

```sh
controller="$PULSE_SOURCE/wasm/test/qualification/cache/hosted/control.py"
echo "29fcaeee59cc53d92bc02b63a7f76f2795e44666a05e95bd7c7006fe8d55e1eb  $controller" | sha256sum -c -
python3 -I "$controller" retire "$work/hosted"
```

## Evidence and acceptance

- Require a driver-to-origin ping and two consecutive batches of 12 expected denials for each endpoint. Any unauthorized success fails readiness. Keep failed starts. One immutable KV activation binds each serial trial to a fresh key. Only read-only admission may repeat, at most six checks. Never retry a measured request.
- The 26 trials require 160 current checks, 104 rechecks and 34 reads. Check exact bytes on fill and hit, separate optional omissions from required 503s on timeout and reserve skip, and reject fallback reads. Cancellation must deny with 403, interruption must return 504, and each must allow an independent refill followed by a warm hit.
- Prompt holds for at least 40 ms. Slow holds for at least 700 ms and waits for eleven follower responses before publication. Diagnostic slow readers must all be pending and release their handles. Diagnostic revocation requires the acknowledgement, denied recheck and allowed sibling hit. Application responses cannot supply missing diagnostic evidence.
- The audit checks the exact reader and event sets, two matching strong listings, marker writes and first visible observations, per-trial POP placement on hosted runs and all 84 diagnostic traces. A missing 504 cleanup timestamp leaves post-send disposal unobserved. A later successful refill cannot prove immediate reclamation after an interruption or trap.
- Preserve identity, helper binaries, observations, summary and hosted snapshots with hashed service IDs. Review uses the original FCQ-01 bundle and rechecks hashes. Keep the raw resources journal private. Missing receipts, timing failures, identity drift or incomplete teardown block qualification.

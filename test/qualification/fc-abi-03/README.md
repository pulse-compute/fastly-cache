# FC-ABI-03 · Observing Core Cache hits

The installed inspection readers select four getters on a found object. Their hit results preserve zero and use an empty string for a missing or unsupported value. The host count is a measurement of the cached object. The configured stale-while-revalidate window describes write policy. Neither field determines eligibility, grants ownership or enables stale delivery.

## Hosted result · 22 December 2026

The [sample](evidence.json) contains 12 requests from DEN, US-Central. Ten were hits and two were fills (83.3% observed hit rate). These synthetic requests verify getter behavior at one POP. They do not estimate production hit rate or compare the two wait profiles.

| Version | Configured window | Fills | Hits | Returned counters on hits | Before scoring |
| --- | ---: | ---: | ---: | --- | --- |
| 1 · stock | 0 s | 1 | 5 | 1, 2, 3, 4, 5 | 6 HTTP 500 responses |
| 2 · fixture | 120 s | 1 | 5 | 1, 1, 2, 2, 3 | 5 responses from version 1 |

Every hit returned its configured window in nanoseconds. Even at the same POP, the second object's reported count repeated. The cause is unknown. Count each request outcome once, regardless of how the object counter changes.

## Scope

One temporary Compute service runs two versions in succession. The optional reader uses the stock package and its default insert with a zero window. The required reader uses a [private fixture](window.mjs) with a separate key, grant and 120-second window. Its temporary package changes only the write options, adding bit 16 and a u64 at offset 32. Both builds use a 30-second TTL. The capture compares each lookup contribution to its stock counterpart, verifies both active binaries against local runs and requires service retirement.

The collector counts the first six responses from each requested version, including the initial fill. Propagation attempts before that version responds are recorded separately. A change of version or request failure after sampling starts fails the run. Each request gets an independent sample ID outside the cache key. The response includes the invoking POP and region when available. Missing values become `unknown`. No trace identifier, service name, IP address or request headers enter the portable samples.

## Replay

Run all three [installed checks](../../README.md#freshness-inspection) against the same Pulse packs. The controlled host checks the exact key, insert options, body and call order. Viceroy 0.22.0 returns unsupported for both observation calls. Local replay verifies delivery with missing fields. The hosted run supplies positive getter evidence.

For authorized QA only, pass `FASTLY_API_TOKEN` to the controller. Choose a new private directory outside the checkout. The controller activates and retires one billable Compute service without backends or store bindings. If interrupted, repeat with `retire` and the same hosted directory. Keep the journal private.

```sh
suite=test/qualification/fc-abi-03
python3 -IB "$suite/hosted.py" run "$hosted" "$inspection" "$fixture"
node "$suite/capture.mjs" "$ordinary" "$inspection" "$fixture" "$hosted" > "$hosted/evidence.json"
node --test "$suite/score.cases.mjs"
```

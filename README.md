# Fastly Cache for Pulse

`@pulse-compute/fastly-cache` lets a Pulse Fastly Native handler look up a small UTF-8 value and take responsibility for a cache fill on a miss. Other requests for the same key can wait for the result within a bounded time. The handler decides what to send to the client.

**RC.2 candidate · unpublished.** The candidate targets Pulse 1.0.0-rc.2. Keep the package private until release approval.

## Reading a public revision

This example uses a fixed public value so only the owner needs to fill. A missing optional highlight can be omitted when the wait expires or there is too little time left. The [required-value example](examples/required.ts) returns 503 in those cases.

```ts
import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill } from '@pulse-compute/fastly-cache';

export default async function handler(ctx: PulseContext) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await lookup(ctx, key);
  if (found.status === 'timeout' || found.status === 'skipped') return ctx.text('Home');
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text('Home / ' + found.text);
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Home / Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}
```

## Choosing a lookup profile

Choose one profile for a compiled application. The named import fixes the wait at build time. An unused import selects nothing.

| Call | Readiness cap | Continuation reserve | Example use |
| --- | ---: | ---: | --- |
| `lookup(ctx, key)` | 150 ms | 250 ms | [Omit the highlight](examples/optional.ts) |
| `lookupRequired(ctx, key)` | 1,000 ms | 250 ms | [Return 503](examples/required.ts) |
| `inspect(ctx, key)` | 150 ms | 250 ms | [Read hit freshness](examples/inspect.ts) |
| `inspectRequired(ctx, key)` | 1,000 ms | 250 ms | Read hit freshness with a longer wait |
| `lookupForRefresh(ctx, key)` | 150 ms | 250 ms | Opt into conditional refresh |
| `lookupRequiredForRefresh(ctx, key)` | 1,000 ms | 250 ms | [Recheck the winning revision](examples/refresh.ts) |

All six profiles use the same transaction and cold-miss claim. Only the refresh profiles can return a separate revalidation claim. The handler chooses the response. No profile retries or starts an origin read. The effective wait is the smaller of the cap and the time left on the original request after reserving 250 ms. Dispatch spends part of this allowance. Readiness at the cutoff is late.

For a protected reader, set `fastly.maxDurationMs` to 4000 and allow the service to become ready before a burst. With just one second left at dispatch the maximum wait falls to 750 ms. A longer wait can keep followers on a single fill when the owner must recheck access. It can also add up to 600 ms of delay on a slow miss compared with the previous 400 ms profile.

To migrate a required reader, import `lookupRequired as lookup` and review the new `fastly.bindings.returningSha256` for the exact operations used. For example, the 1,000 ms lookup with both fill and cancel uses `e392eaa7338b47816e9eb41ce43f677ff4468c1683f12d14f509165025a5414e`. Omitting cancel changes that grant. The [reviewed grant table](https://github.com/pulse-compute/fastly-cache/blob/main/test/lookup-grants.json) lists the ordinary and inspection profiles and their operation sets. Existing lookup grants are unchanged. Mixing lookup or inspection profiles in one build conflicts because they supply the same Pulse operation.

## Inspecting freshness

Choose `inspect` or `inspectRequired` at build time to read object freshness, hit count and the configured stale window. On a hit the result carries the same `text` plus five measurements and two metadata fields. Decimal strings preserve unsigned 64-bit precision. An empty string means unavailable. The string `"0"` is a valid measurement.

| Hit field | Meaning |
| --- | --- |
| `ageNs` | Host-reported object age, which can include initial age. It cannot establish residence time at this POP. |
| `maxAgeNs` | The object's configured maximum age. |
| `remainingNs` | Maximum age minus age, clamped at zero before conversion. Empty if either input is missing. |
| `hits` | Host-reported object hit count. To measure request hit rate, divide observed hits by total requests in the sample. |
| `staleWhileRevalidateNs` | Configured stale-while-revalidate window in nanoseconds. Stale delivery stays disabled. |
| `revision`, `validator` | Immutable revision and representation validator. Both are empty if the record is missing, invalid or bound to a different revision. |

The cache state determines whether the read is eligible and who owns a fill. Each getter can fail independently. Neither zero remaining time nor a getter error can grant a claim, trigger a retry or change a hit into a miss. Only the diagnostic example sends readings as headers.

Inspection adds five `fastly_cache` imports, `get_age_ns`, `get_max_age_ns`, `get_hits`, `get_stale_while_revalidate_ns` and `get_user_metadata`. Update the inspection grant for your wait profile and operation set. Hosts must link all five imports. Viceroy 0.22.0 returns unsupported for hit count and stale window. The diagnostic example also reads optional POP and region after lookup. These values never enter the cache key or stored body. To omit them, select the corresponding ordinary lookup and its original grant. See the [installed checks](test/README.md#freshness-inspection).

## Writing public revision metadata

Use `fillWithMetadata` in place of `fill` when a trusted source supplies an immutable revision and a public representation validator. Select just one fill shape per build. Review the [grant](test/lookup-grants.json) for that reader, fill and any cancellation call.

```ts
import { inspect, fillWithMetadata } from '@pulse-compute/fastly-cache';

export default async function handler(ctx) {
  const key = 'site:global:home:public:highlight:r1:v1:utf8';
  const found = await inspect(ctx, key);
  if (found.status === 'hit') return ctx.text(found.text);
  if (found.status === 'miss') {
    const saved = await fillWithMetadata(ctx, key, found.claim, 'Featured', 30, 'r1', 'highlight-42', 120);
    if (saved.status === 'filled') return ctx.text('Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}
```

The arguments after the ordinary TTL are revision, validator and stale-while-revalidate seconds. This package accepts integer windows from 0 through 300. Zero disables the window. A positive value configures the host while the reader still withholds stale bytes.

The entire `v1:<revision>:<validator>` record must fit in 256 UTF-8 bytes, including both separators. For metadata writes, the revision must equal the sixth key segment. Use a nonempty validator without colons, ASCII whitespace, control characters or DEL. Only share public content identifiers. Keep credentials, grants, access decisions and personal data out of both fields. Invalid inputs release the claim before insertion and return an error with code `metadata`.

Existing text-only entries retain their normal delivery rules. Treat empty fields as missing proof. A well-formed validator still needs comparison with current authority. Neither field authorizes delivery or refresh. The inspection profiles perform no metadata updates.

## Conditional refresh

Use one refresh-capable lookup and the [grant for its exact operation set](test/refresh-grants.json). A call to `refresh` adds `fastly_cache.transaction_update`. Existing lookup and inspection grants remain unchanged.

A cold miss can fill as usual. A **found owner** has both FOUND and MUST_INSERT_OR_UPDATE. Before transferring ownership, the reader checks the bounded v1 record against the revision key. An invalid or absent record cancels and bypasses. A valid record produces `revalidate` with a one-use claim, metadata and measurements. This result carries no cached text. Followers cannot mutate or serve stale bytes.

After waiting, recheck access and resolve the current revision and strong representation validator from a trusted source. The [example](examples/refresh.ts) uses a two-revision public catalog. In protected handlers, recheck caller-specific authorization as well. Never copy proof from the cached result into the authority inputs.

```ts
const renewed = await refresh(ctx, key, found.claim, 60, currentRevision, currentValidator, 30, permitted);
```

- Supply integer TTL (1–300 seconds), winning revision, current validator, integer stale window (0–300 seconds) and the fresh permission decision. Only an exact match updates. Success resets initial age, writes the same v1 record and changes freshness without opening a body writer.
- `ineligible` means the decision, proof or options failed and the claim was cancelled. Cancel directly when authority is unavailable. For changed content, settle the obsolete claim and use the new revision key on a subsequent request.
- `refreshed` acknowledges a metadata update. It confers no permission to send protected content. Withhold content on errors. A failed update acknowledgement has outcome `unknown`. A failed close after an acknowledged update has outcome `committed`. Never retry either mutation.

## Ownership and limits

Use named imports and bind each awaited result to a local variable. A fresh invocation can attempt one lookup. Only a miss or an opt-in revalidation returns a claim. Use it exactly once with the original key and context.

| Result | Handler behavior |
|---|---|
| `hit` | Validate and use the returned text. An empty string is a valid hit. |
| `miss` | Prepare the value and call `fill(ctx, key, claim, text, ttlSeconds)`. If the value cannot be published, call `cancel(ctx, key, claim)`. |
| `revalidate` | Recheck authority, then refresh or cancel. This claim cannot fill. |
| `timeout` or `skipped` | Omit optional content or reject the request. The waiter owns no claim. |
| `bypass` | Inspect the reason and use an appropriate uncached path. |
| `error` | Inspect the code and write outcome. Never retry a write whose outcome is unknown. |

The [type declarations](index.d.ts) define the full result unions. The readiness cap does not bound total request duration. Acquisition, body reads, cleanup and application work also consume the request budget.

- Use eight nonempty, colon-separated ASCII segments. A suggested order is application, tenant, object, audience, representation, revision, schema and encoding. Each segment permits letters, digits, dot, underscore and hyphen. The key is limited to 118 bytes before the ten-byte namespace prefix.
- Values are at most 4,096 UTF-8 bytes. TTL is an integer from 1 through 300 seconds.
- Keep credentials and personalized data out of shared keys and values. For protected data, authorize before lookup and recheck access and revision after waiting or fetching. Cancel a retained claim if the value is no longer eligible.
- The package owns its API, lowering and cache operations. Pulse owns provider admission, readiness, deadline enforcement and the execution lifecycle. The handler owns access policy and the response. Direct JavaScript calls throw `PULSE_HOST_EXTENSION_TARGET`.

## Observing a cache read

The [observed reader](examples/observed.ts) uses the existing Pulse logger and response headers with [Pulse #694](https://github.com/pulse-compute/pulse/pull/694) or later on Fastly Native. It checks the published revision before and after the required lookup. A revoked owner cancels its claim. The example uses the reviewed `lookupRequired` + `fill` + `cancel` grant and a 4 s request budget.

Set `published` to `r1` in the service's `pulse_config` Config Store for this example. In the same store, choose `cache_observation` for the service.

| Value | Behavior |
| --- | --- |
| Missing or unrecognized | Skip metadata reads, logs and diagnostic headers. |
| `log` | Emit one `cache.read.v1` line after lookup or settlement, including cache failures. |
| `headers` | Also attach the current observations to successful responses. Use only on a restricted diagnostic service. |

The line records the cache outcome, execution POP and region, sandbox trace ID, connecting peer's country and subdivision, and mobile, tablet and bot hints. Missing fields become `unknown`. A sandbox can serve multiple requests, a relay can be the peer and a client can choose its User-Agent. Keep these observations out of access decisions and cache keys.

Only the revision text enters the cache. The handler builds a fresh `private, no-store` response for every request. A client cannot turn on diagnostics. A denied or changed revision produces neither observations nor diagnostic headers. See the [installed replay](test/README.md#observed-reader) for the header names and test procedure.

## Development

Use Node 24 and npm. The first command sequence checks the package contract, named imports, diagnostics, JavaScript behavior and TypeScript claim types.

```sh
npm ci --ignore-scripts
npm test
```

For the packed consumer check, use the pinned public Pulse source. No Fastly account is required.

```sh
git clone --filter=blob:none https://github.com/pulse-compute/pulse.git ../pulse-cache-check
git -C ../pulse-cache-check checkout --detach 4a799e9a660c4c9323f21adc54e1845c857d3154
PULSE_SOURCE=../pulse-cache-check npm run test:contract
```

The check packs this repository, installs the tarball offline in a temporary consumer, and links the source checkout's contracts package. It validates generated contributions, claim dependencies, runtime digests and the wait protocol. The optional contracts peer is pinned to the candidate used for qualification. A passing contract check establishes neither a complete Native build nor a provider grant.

## Qualification

The starting point is Pulse's [bounded cache experiment](https://github.com/pulse-compute/pulse/tree/4a799e9a660c4c9323f21adc54e1845c857d3154/wasm/test/fixtures/returning-cache-bounded) and its [shared implementation](https://github.com/pulse-compute/pulse/tree/4a799e9a660c4c9323f21adc54e1845c857d3154/wasm/test/fixtures/returning-cache). The standalone package has its own identity, `pulse.fastly-cache`, and implementation digests. An earlier fixture grant cannot authorize it.

The [upstream hosted review](https://github.com/pulse-compute/pulse/pull/678) recorded 170 of 180 passing trials for the fixture. Ten timing cases remain unresolved. The protected-reader qualification below uses the standalone package.

FC-RC2-04 exercised the 1,000 ms required wait at two sites with a 250 ms reserve. All 92 cases at a 4 s request budget passed. At 2 s a slow owner expired and a warm request refilled. Both outcomes inform the recommended budget. The protected reader rechecks authorization before both fill and hit delivery. See the [installed consumer checks](test/README.md) for package verification.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

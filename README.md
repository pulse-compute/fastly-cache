# Fastly Cache for Pulse

`@pulse-compute/fastly-cache` lets a Pulse Fastly Native handler look up a small UTF-8 value and take responsibility for a cache fill on a miss. Other requests for the same key can wait for the result within a bounded time. The handler decides what to send to the client.

**Experimental · unpublished.** This repository is public. The package is marked private to prevent accidental npm publication. Pulse 1.0.0-rc.1 lacks the required returning extension. No released version is qualified for this package yet.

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

| Call | Readiness cap | Continuation reserve | Example on timeout or skip |
| --- | ---: | ---: | --- |
| `lookup(ctx, key)` | 150 ms | 250 ms | [Omit the highlight](examples/optional.ts) |
| `lookupRequired(ctx, key)` | 400 ms | 250 ms | [Return 503](examples/required.ts) |

Both calls use the same transaction, claim type and result union. The handler chooses the response. Neither call retries or starts an origin read. The effective wait is the smaller of the cap and the time left on the original request after reserving 250 ms. Dispatch spends part of this allowance. Readiness at the cutoff is late.

To migrate a required reader, import `lookupRequired as lookup` and review the new `fastly.bindings.returningSha256` for the exact operations used. For example, the 400 ms lookup with both fill and cancel uses `890ebb38d00213242457f4fce521eb50a1c77b56f5cee482dc5c62bf4a29d347`. Omitting cancel changes that grant. The [reviewed grant table](https://github.com/pulse-compute/fastly-cache/blob/main/test/lookup-grants.json) lists each profile and operation set. Existing 150 ms grants are unchanged. Calls to both profiles in one build conflict because both supply the same Pulse operation.

## Ownership and limits

Use named imports and bind each awaited result to a local variable. A fresh invocation can attempt one lookup. Only a miss returns a claim. Use it exactly once with the original key and context.

| Result | Handler behavior |
|---|---|
| `hit` | Validate and use the returned text. An empty string is a valid hit. |
| `miss` | Prepare the value and call `fill(ctx, key, claim, text, ttlSeconds)`. If the value cannot be published, call `cancel(ctx, key, claim)`. |
| `timeout` or `skipped` | Omit optional content or reject the request. The waiter owns no claim. |
| `bypass` | Inspect the reason and use an appropriate uncached path. |
| `error` | Inspect the code and write outcome. Never retry a write whose outcome is unknown. |

The [type declarations](index.d.ts) define the full result unions. The readiness cap does not bound total request duration. Acquisition, body reads, cleanup and application work also consume the request budget.

- Use eight nonempty, colon-separated ASCII segments. A suggested order is application, tenant, object, audience, representation, revision, schema and encoding. Each segment permits letters, digits, dot, underscore and hyphen. The key is limited to 118 bytes before the ten-byte namespace prefix.
- Values are at most 4,096 UTF-8 bytes. TTL is an integer from 1 through 300 seconds.
- Keep credentials and personalized data out of shared keys and values. For protected data, authorize before lookup and recheck access and revision after waiting or fetching. Cancel a retained claim if the value is no longer eligible.
- The package owns its API, lowering and cache operations. Pulse owns provider admission, readiness, deadline enforcement and the execution lifecycle. The handler owns access policy and the response. Direct JavaScript calls throw `PULSE_HOST_EXTENSION_TARGET`.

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

The check packs this repository, installs the tarball offline in a temporary consumer, and links the source checkout's contracts package. It validates generated contributions, claim dependencies, runtime digests and the wait protocol. The optional peer entry leaves toolchain selection to the developer while the public version range is undecided. A passing contract check establishes neither a complete Native build nor a provider grant.

## Qualification

The starting point is Pulse's [bounded cache experiment](https://github.com/pulse-compute/pulse/tree/4a799e9a660c4c9323f21adc54e1845c857d3154/wasm/test/fixtures/returning-cache-bounded) and its [shared implementation](https://github.com/pulse-compute/pulse/tree/4a799e9a660c4c9323f21adc54e1845c857d3154/wasm/test/fixtures/returning-cache). The standalone package has its own identity, `pulse.fastly-cache`, and implementation digests. An earlier fixture grant cannot authorize it.

The [upstream hosted review](https://github.com/pulse-compute/pulse/pull/678) recorded 170 of 180 passing trials for the fixture. Ten timing cases remain unresolved. This repository has no hosted qualification yet.

Before release, review the exact package and grant against a packed Pulse candidate, compile the examples, audit the emitted Wasm imports, exercise contention and cleanup locally, and repeat the paired hosted schedule. Pin the compatible peer range before enabling publication.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

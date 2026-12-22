import { lookup, lookupRequired, inspect, inspectRequired, lookupForRefresh, lookupRequiredForRefresh, refresh, fill, fillWithMetadata, cancel } from '@pulse-compute/fastly-cache';

async function read(ctx: object, key: string, content?: string) {
  const result = await lookup(ctx, key);
  if (result.status === 'hit') return result.text;
  if (result.status === 'miss') {
    if (content === undefined) return cancel(ctx, key, result.claim);
    return fill(ctx, key, result.claim, content, 30);
  }
  if (result.status === 'timeout') {
    // @ts-expect-error A waiting reader cannot cancel the owner.
    await cancel(ctx, key, result.claim);
  }
  // @ts-expect-error Arbitrary strings cannot satisfy the claim type.
  await fill(ctx, key, 'fake', 'text', 1);
}

async function required(ctx: object, key: string) {
  const found: Awaited<ReturnType<typeof lookup>> = await lookupRequired(ctx, key);
  if (found.status === 'miss') return cancel(ctx, key, found.claim);
  // @ts-expect-error The request cannot choose its own wait cap.
  await lookupRequired(ctx, key, 500);
}

async function freshness(ctx: object, key: string) {
  const info: Awaited<ReturnType<typeof inspect>> = await inspectRequired(ctx, key);
  if (info.status === 'hit') {
    const readings: string[] = [info.ageNs, info.maxAgeNs, info.remainingNs, info.hits, info.staleWhileRevalidateNs, info.revision, info.validator];
    // @ts-expect-error A zero reading does not grant permission to fill.
    await fill(ctx, key, info.claim, info.text, 30);
    return readings;
  }
  // @ts-expect-error No readings on a miss, skip, timeout, bypass or error.
  info.ageNs;
  if (info.status === 'miss') {
    // @ts-expect-error Metadata writes also require a matching claim.
    await fillWithMetadata(ctx, key, 'forged', 'value', 30, 'r1', 'example', 0);
    return fillWithMetadata(ctx, key, info.claim, 'value', 30, 'r1', 'example', 0);
  }
}

async function ordinary(ctx: object, key: string) {
  const result = await lookup(ctx, key);
  // @ts-expect-error The ordinary hit contract has no inspection fields.
  if (result.status === 'hit') return result.remainingNs;
}

async function revalidate(ctx: object, key: string, permitted: boolean) {
  const found: Awaited<ReturnType<typeof lookupForRefresh>> = await lookupRequiredForRefresh(ctx, key);
  if (found.status === 'revalidate') {
    // @ts-expect-error Owners cannot read stale bytes.
    found.text;
    // @ts-expect-error Revalidation cannot be used to replace the body.
    await fill(ctx, key, found.claim, 'other', 60);
    if (!permitted) return cancel(ctx, key, found.claim);
    return refresh(ctx, key, found.claim, 60, 'r1', 'original', 30, permitted);
  }
  if (found.status === 'miss') {
    // @ts-expect-error A cold fill cannot update metadata.
    await refresh(ctx, key, found.claim, 60, 'r1', 'original', 30, true);
    return cancel(ctx, key, found.claim);
  }
}

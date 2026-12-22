import { lookup, lookupRequired, fill, cancel } from '@pulse-compute/fastly-cache';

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

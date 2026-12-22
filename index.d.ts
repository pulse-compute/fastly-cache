// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
declare const brand: unique symbol;
type Claim = string & { readonly [brand]: true };
type Bypass = { status: 'bypass', reason: 'disabled' | 'stale' | 'unavailable' | 'too-large' };
type Failure = { status: 'error', code: 'key' | 'ttl' | 'utf8' | 'claim' | 'budget' | 'lookup' | 'state'
  | 'read' | 'insert' | 'write' | 'cancel' | 'close', outcome: 'not-written' | 'committed' | 'unknown' };
/** Up to 150 ms of readiness waiting, with 250 ms reserved. */
export function lookup(ctx: object, key: string): Promise<
  { status: 'hit', text: string } | { status: 'miss', claim: Claim } |
  { status: 'timeout' } | { status: 'skipped' } | Bypass | Failure>;
/** Up to 1000 ms of readiness waiting, with the same reserve and result contract. */
export const lookupRequired: typeof lookup;
export function fill(ctx: object, key: string, claim: Claim, text: string, ttlSeconds: number):
  Promise<{ status: 'filled' } | Bypass | Failure>;
export function cancel(ctx: object, key: string, claim: Claim): Promise<{ status: 'cancelled' } | Failure>;

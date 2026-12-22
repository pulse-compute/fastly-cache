// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
declare const brand: unique symbol;
type RefreshClaim = string & { readonly [brand]: 'refresh' };
type Claim = string & { readonly [brand]: true };
type Bypass = { status: 'bypass', reason: 'disabled' | 'stale' | 'unavailable' | 'too-large' };
type Failure = { status: 'error', code: 'key' | 'ttl' | 'utf8' | 'claim' | 'budget' | 'lookup' | 'state'
  | 'read' | 'insert' | 'write' | 'cancel' | 'close', outcome: 'not-written' | 'committed' | 'unknown' };
type Hit = { status: 'hit', text: string };
type Other = { status: 'miss', claim: Claim } | { status: 'timeout' } | { status: 'skipped' } | Bypass | Failure;
/** Unsigned decimal counts and nanoseconds. Each unavailable reading is the empty string. */
type Freshness = {
  /** Object age can include initial age. */
  ageNs: string;
  maxAgeNs: string;
  /** Saturates at zero. Empty if either measurement is unavailable. */
  remainingNs: string;
  /** Host-reported hit count for this object. */
  hits: string;
  /** Configured window in nanoseconds. Does not enable stale delivery. */
  staleWhileRevalidateNs: string;
};
/** Both fields are empty if proof is absent, invalid or for a different key revision. */
type Metadata = { revision: string, validator: string };
/** Up to 150 ms of readiness waiting, with 250 ms reserved. */
export function lookup(ctx: object, key: string): Promise<Hit | Other>;
/** Up to 1000 ms of readiness waiting, with the same reserve and result contract. */
export const lookupRequired: typeof lookup;
/** Same wait and ownership as lookup, with freshness on hits. */
export function inspect(ctx: object, key: string): Promise<(Hit & Freshness & Metadata) | Other>;
/** Same wait and ownership as lookupRequired, with freshness on hits. */
export const inspectRequired: typeof inspect;
/** Found owners receive proof and a one-use reference, never cached text. */
export function lookupForRefresh(ctx: object, key: string): Promise<Awaited<ReturnType<typeof inspect>> |
  ({ status: 'revalidate', claim: RefreshClaim } & Freshness & Metadata)>;
export const lookupRequiredForRefresh: typeof lookupForRefresh;
/** Pass the current authoritative revision, validator and permission after waiting. */
export function refresh(ctx: object, key: string, claim: RefreshClaim, ttlSeconds: number,
  revision: string, validator: string, staleWhileRevalidateSeconds: number, permitted: boolean):
  Promise<{ status: 'refreshed' } | { status: 'ineligible' } |
    { status: 'error', code: 'claim' | 'update' | 'close' | 'budget' | 'cancel',
      outcome: 'not-written' | 'committed' | 'unknown' }>;
export function fill(ctx: object, key: string, claim: Claim, text: string, ttlSeconds: number):
  Promise<{ status: 'filled' } | Bypass | Failure>;
/** Store a v1 record of at most 256 UTF-8 bytes with the representation. */
export function fillWithMetadata(ctx: object, key: string, claim: Claim, text: string, ttlSeconds: number,
  revision: string, validator: string, staleWhileRevalidateSeconds: number):
  Promise<{ status: 'filled' } | Bypass | Failure |
    { status: 'error', code: 'metadata', outcome: 'not-written' }>;
export function cancel(ctx: object, key: string, claim: Claim | RefreshClaim): Promise<{ status: 'cancelled' } | Failure>;

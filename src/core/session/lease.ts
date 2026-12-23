/**
 * Single-owner lease logic.
 *
 * Only one bot worker may hold the WhatsApp session at a time. In production
 * this is backed by a Postgres advisory lock plus a lease row for visibility.
 * The decision function is pure so fencing and expiry are unit testable.
 */

export interface Lease {
  readonly holder: string;
  readonly fencingToken: number;
  readonly expiresAt: number;
  readonly updatedAt: number;
}

export type LeaseDecision =
  | { readonly action: 'acquire'; readonly fencingToken: number }
  | { readonly action: 'renew'; readonly fencingToken: number }
  | { readonly action: 'wait'; readonly until: number }
  | { readonly action: 'lost'; readonly fencingToken: number };

export function decideLease(
  current: Lease | null,
  holder: string,
  now: number
): LeaseDecision {
  if (current === null || now >= current.expiresAt) {
    return {
      action: 'acquire',
      fencingToken: (current?.fencingToken ?? 0) + 1,
    };
  }
  if (current.holder === holder) {
    return { action: 'renew', fencingToken: current.fencingToken };
  }
  return { action: 'wait', until: current.expiresAt };
}

export function nextLease(
  current: Lease | null,
  decision: LeaseDecision,
  holder: string,
  now: number,
  ttlMs: number
): Lease | null {
  switch (decision.action) {
    case 'acquire':
    case 'renew': {
      // Renew keeps the existing expiry window fresh; acquire starts one.
      const fencingToken = decision.fencingToken;
      return {
        holder,
        fencingToken,
        expiresAt: now + ttlMs,
        updatedAt: now,
      };
    }
    case 'wait':
      return current;
    case 'lost':
      return current;
    default:
      return current;
  }
}

/** A worker must stop touching the session if its lease expired. */
export function leaseIsValid(lease: Lease | null, holder: string, now: number): boolean {
  return lease !== null && lease.holder === holder && now < lease.expiresAt;
}

/**
 * Pure state machine for the pair-code flow.
 *
 * The website never talks to WhatsApp directly. It writes a pairing request,
 * the single bot worker picks it up, asks zapo for a code, and writes the code
 * back. Every transition lives here so it can be tested with a fake clock.
 */

export type PairingStatus =
  | 'idle'
  | 'queued'
  | 'code'
  | 'linked'
  | 'expired'
  | 'error';

export interface PairingState {
  readonly status: PairingStatus;
  readonly phone: string | null;
  readonly code: string | null;
  readonly codeExpiresAt: number | null;
  readonly attempts: number;
  readonly nextRequestAt: number;
  readonly lastError: string | null;
  readonly updatedAt: number;
}

export type PairingEvent =
  | { readonly type: 'request'; readonly phone: string }
  | { readonly type: 'code-issued'; readonly code: string; readonly expiresAt: number }
  | { readonly type: 'request-failed'; readonly reason: string; readonly retryAt?: number }
  | { readonly type: 'paired' }
  | { readonly type: 'refresh' }
  | { readonly type: 'cancel' };

/** WhatsApp rate limits the pairing handshake, so requests are spaced out. */
export const MIN_REQUEST_INTERVAL_MS = 60_000;
export const BASE_RETRY_MS = 5 * 60_000;
export const MAX_RETRY_MS = 60 * 60_000;
export const DEFAULT_CODE_TTL_MS = 5 * 60_000;

export function initialPairingState(now = 0): PairingState {
  return {
    status: 'idle',
    phone: null,
    code: null,
    codeExpiresAt: null,
    attempts: 0,
    nextRequestAt: 0,
    lastError: null,
    updatedAt: now,
  };
}

/** Exponential backoff after a failed pairing handshake, capped at one hour. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(10, attempts - 1));
  return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** exponent);
}

export function canStartPairing(state: PairingState, now: number): boolean {
  if (state.phone === null) return false;
  if (state.status !== 'queued') return false;
  return now >= state.nextRequestAt;
}

/** Marks a code as expired once its TTL passed. */
export function settlePairing(state: PairingState, now: number): PairingState {
  if (
    state.status === 'code' &&
    state.codeExpiresAt !== null &&
    now >= state.codeExpiresAt
  ) {
    return {
      ...state,
      status: 'expired',
      code: null,
      codeExpiresAt: null,
      nextRequestAt: state.nextRequestAt,
      updatedAt: now,
    };
  }
  return state;
}

export function reducePairing(
  state: PairingState,
  event: PairingEvent,
  now: number
): PairingState {
  const current = settlePairing(state, now);

  switch (event.type) {
    case 'request': {
      const phone = event.phone.trim();
      if (!phone) return current;
      const busy =
        current.status === 'queued' ||
        current.status === 'code' ||
        current.status === 'linked';
      if (busy && current.phone === phone) return current;
      if (busy) return current;
      if (now < current.nextRequestAt) return current;
      return {
        status: 'queued',
        phone,
        code: null,
        codeExpiresAt: null,
        attempts: current.attempts,
        nextRequestAt: now,
        lastError: null,
        updatedAt: now,
      };
    }
    case 'code-issued': {
      if (current.status !== 'queued') return current;
      return {
        ...current,
        status: 'code',
        code: event.code,
        codeExpiresAt: event.expiresAt,
        attempts: current.attempts + 1,
        nextRequestAt: now + MIN_REQUEST_INTERVAL_MS,
        lastError: null,
        updatedAt: now,
      };
    }
    case 'request-failed': {
      if (current.status !== 'queued') return current;
      const attempts = current.attempts + 1;
      return {
        ...current,
        status: 'error',
        code: null,
        codeExpiresAt: null,
        attempts,
        lastError: event.reason,
        nextRequestAt: Math.max(
          current.nextRequestAt,
          event.retryAt ?? now + retryDelayMs(attempts)
        ),
        updatedAt: now,
      };
    }
    case 'paired': {
      return {
        ...current,
        status: 'linked',
        code: null,
        codeExpiresAt: null,
        lastError: null,
        updatedAt: now,
      };
    }
    case 'refresh': {
      if (current.phone === null) return current;
      if (current.status === 'linked') return current;
      if (now < current.nextRequestAt) return current;
      return {
        ...current,
        status: 'queued',
        lastError: null,
        updatedAt: now,
      };
    }
    case 'cancel': {
      return initialPairingState(now);
    }
    default:
      return current;
  }
}

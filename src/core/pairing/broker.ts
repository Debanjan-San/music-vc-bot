import {
  MIN_REQUEST_INTERVAL_MS,
  canStartPairing,
  reducePairing,
  settlePairing,
} from './machine.ts';
import type { PairingState } from './machine.ts';
import type { Clock } from '../../shared/clock.ts';
import type { Logger } from '../../shared/logger.ts';
import { normalizePhoneNumber } from '../../shared/phone.ts';
import type {
  PairingPatch,
  PairingRecord,
  PairingRepository,
} from '../../ports/repositories.ts';
import type { PairingCode } from '../../ports/whatsapp.ts';

export interface PairingTransport {
  requestPairingCode(phone: string): Promise<PairingCode>;
}

export function pairingStateFromRecord(record: PairingRecord): PairingState {
  return {
    status: record.status,
    phone: record.phone,
    code: record.code,
    codeExpiresAt: record.codeExpiresAt,
    attempts: record.attempts,
    nextRequestAt: record.nextRequestAt,
    lastError: record.lastError,
    updatedAt: record.updatedAt,
  };
}

export function pairingPatchFromState(state: PairingState): PairingPatch {
  return {
    status: state.status === 'idle' ? 'error' : state.status,
    code: state.code,
    codeExpiresAt: state.codeExpiresAt,
    attempts: state.attempts,
    nextRequestAt: state.nextRequestAt,
    lastError: state.lastError,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Drives the pair-code handshake for the one bot worker.
 * The web UI only writes rows; this class talks to the WhatsApp transport.
 */
export class PairingBroker {
  readonly #repo: PairingRepository;
  readonly #transport: PairingTransport;
  readonly #clock: Clock;
  readonly #logger: Logger;
  readonly #maxAttempts: number;

  constructor(deps: {
    repo: PairingRepository;
    transport: PairingTransport;
    clock: Clock;
    logger: Logger;
    maxAttempts?: number;
  }) {
    this.#repo = deps.repo;
    this.#transport = deps.transport;
    this.#clock = deps.clock;
    this.#logger = deps.logger;
    this.#maxAttempts = deps.maxAttempts ?? 5;
  }

  async tick(): Promise<void> {
    const record = await this.#repo.active();
    if (!record) return;
    const now = this.#clock.now();
    let state = settlePairing(pairingStateFromRecord(record), now);
    if (state.status === 'linked') return;

    if (
      (state.status === 'expired' ||
        (state.status === 'error' && state.attempts < this.#maxAttempts)) &&
      now >= state.nextRequestAt
    ) {
      state = reducePairing(state, { type: 'refresh' }, now);
    }

    if (canStartPairing(state, now) && state.phone !== null) {
      try {
        const pairing = await this.#transport.requestPairingCode(state.phone);
        state = reducePairing(
          state,
          { type: 'code-issued', code: pairing.code, expiresAt: pairing.expiresAt },
          now
        );
        this.#logger.info('pairing code issued', { phone: `+${state.phone}` });
      } catch (error) {
        state = reducePairing(
          state,
          { type: 'request-failed', reason: errorMessage(error) },
          now
        );
        this.#logger.warn('pairing code request failed', {
          err: errorMessage(error),
          retryAt: state.nextRequestAt,
        });
      }
    }

    await this.#repo.update(record.id, pairingPatchFromState(state), now);
  }

  /** zapo emitted a fresh code (possibly without an explicit request). */
  async onPairingCode(pairing: PairingCode): Promise<void> {
    const record = await this.#repo.active();
    if (!record) return;
    const now = this.#clock.now();
    await this.#repo.update(
      record.id,
      {
        status: 'code',
        code: pairing.code,
        codeExpiresAt: pairing.expiresAt,
        nextRequestAt: now + MIN_REQUEST_INTERVAL_MS,
        lastError: null,
      },
      now
    );
  }

  async onPaired(): Promise<void> {
    const record = await this.#repo.active();
    if (!record) return;
    const now = this.#clock.now();
    await this.#repo.update(
      record.id,
      { status: 'linked', code: null, codeExpiresAt: null, lastError: null },
      now
    );
    this.#logger.info('bot paired successfully');
  }

  async onFatalDisconnect(reason: string): Promise<void> {
    const record = await this.#repo.active();
    if (!record) return;
    const now = this.#clock.now();
    await this.#repo.update(
      record.id,
      { status: 'error', lastError: reason, nextRequestAt: now + MIN_REQUEST_INTERVAL_MS },
      now
    );
  }
}

export type PairingActionResult =
  | { readonly ok: true; readonly record: PairingRecord }
  | { readonly ok: false; readonly reason: string; readonly retryAt?: number };

/** Website-facing actions. No WhatsApp transport is touched here. */
export class PairingService {
  readonly #repo: PairingRepository;
  readonly #clock: Clock;

  constructor(deps: { repo: PairingRepository; clock: Clock }) {
    this.#repo = deps.repo;
    this.#clock = deps.clock;
  }

  async current(): Promise<PairingRecord | null> {
    return this.#repo.latest();
  }

  async start(rawPhone: string): Promise<PairingActionResult> {
    const phone = normalizePhoneNumber(rawPhone);
    if (!phone) return { ok: false, reason: 'invalid phone number' };

    const active = await this.#repo.active();
    if (active) {
      if (active.phone === phone) return { ok: true, record: active };
      return { ok: false, reason: 'another pairing request is in progress' };
    }

    const now = this.#clock.now();
    const latest = await this.#repo.latest();
    if (latest && now - latest.createdAt < 30_000) {
      return {
        ok: false,
        reason: 'please wait before starting another pairing',
        retryAt: latest.createdAt + 30_000,
      };
    }

    const record = await this.#repo.create(phone, now);
    return { ok: true, record };
  }

  async refresh(): Promise<PairingActionResult> {
    const active = await this.#repo.active();
    if (!active) return { ok: false, reason: 'no pairing request is active' };
    const now = this.#clock.now();
    const state = reducePairing(pairingStateFromRecord(active), { type: 'refresh' }, now);
    if (state.status !== 'queued') {
      return { ok: false, reason: 'cooldown', retryAt: active.nextRequestAt };
    }
    const updated = await this.#repo.update(active.id, pairingPatchFromState(state), now);
    if (!updated) return { ok: false, reason: 'pairing request disappeared' };
    return { ok: true, record: updated };
  }

  async cancel(): Promise<boolean> {
    const active = await this.#repo.active();
    if (!active) return false;
    return this.#repo.remove(active.id);
  }
}

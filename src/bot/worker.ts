import { LEASE_TTL_MS, PAIRING_POLL_MS, SETTING_KEYS } from '../shared/constants.ts';
import type { Clock } from '../shared/clock.ts';
import type { Logger } from '../shared/logger.ts';
import type { LeaseRepository, SettingsRepository } from '../ports/repositories.ts';
import type { IncomingMessage, WhatsAppPort } from '../ports/whatsapp.ts';
import type { PairingBroker } from '../core/pairing/broker.ts';

const FATAL_DISCONNECT = /logged_out|device_removed|bad_session|client_outdated/i;

export interface BotWorkerDeps {
  readonly instanceId: string;
  readonly whatsapp: WhatsAppPort;
  readonly lease: LeaseRepository;
  readonly settings: SettingsRepository;
  readonly broker: PairingBroker;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly onMessage: (message: IncomingMessage) => Promise<void>;
  readonly onLeaseLost?: () => void;
  readonly leaseTtlMs?: number;
  readonly pollMs?: number;
}

export type BotWorkerStart =
  | { readonly status: 'started' }
  | { readonly status: 'lease-held'; readonly until: number };

/**
 * Owns the single WhatsApp connection for the process lifetime:
 * acquires the lease, connects, polls the pairing broker, renews the lease.
 */
export class BotWorker {
  readonly #deps: BotWorkerDeps;
  readonly #leaseTtlMs: number;
  readonly #pollMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;
  #lastStatusFingerprint = '';

  constructor(deps: BotWorkerDeps) {
    this.#deps = deps;
    this.#leaseTtlMs = deps.leaseTtlMs ?? LEASE_TTL_MS;
    this.#pollMs = deps.pollMs ?? PAIRING_POLL_MS;
  }

  async start(): Promise<BotWorkerStart> {
    const { lease, clock, whatsapp, broker, logger, instanceId } = this.#deps;
    const now = clock.now();
    const acquired = await lease.tryAcquire(instanceId, now, this.#leaseTtlMs);
    if (!acquired) {
      const current = await lease.get();
      return { status: 'lease-held', until: current?.expiresAt ?? now };
    }

    try {
      await whatsapp.connect({
        onMessage: async (message) => {
          await this.#deps.onMessage(message);
        },
        onPairingCode: async (pairing) => {
          await broker.onPairingCode(pairing);
        },
        onPaired: async () => {
          await broker.onPaired();
        },
        onDisconnect: async (reason) => {
          logger.warn('whatsapp disconnected', { reason });
          if (FATAL_DISCONNECT.test(reason)) {
            await broker.onFatalDisconnect(reason);
          }
        },
      });
    } catch (error) {
      await lease.release(instanceId).catch(() => undefined);
      throw error;
    }

    this.#timer = setInterval(() => {
      void this.#tick();
    }, this.#pollMs);
    this.#timer.unref?.();
    logger.info('bot worker started', { instanceId });
    return { status: 'started' };
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return;
    const { lease, clock, broker, logger, instanceId, settings, whatsapp } = this.#deps;
    try {
      const now = clock.now();
      let renewed = await lease.renew(instanceId, now, this.#leaseTtlMs);
      if (!renewed) {
        // A stalled event loop (heavy post-pairing work) can let the lease
        // expire; take it back if nobody else did.
        renewed = await lease.tryAcquire(instanceId, now, this.#leaseTtlMs);
      }
      if (!renewed) {
        logger.error('lease lost, stopping the bot worker');
        await this.stop();
        this.#deps.onLeaseLost?.();
        return;
      }

      const resetRequested = await settings.get(SETTING_KEYS.sessionResetRequested);
      if (resetRequested) {
        await settings.delete(SETTING_KEYS.sessionResetRequested);
        logger.warn('session reset requested from the website');
        await whatsapp.resetSession();
      }

      await this.#reportStatus();
      await broker.tick();
    } catch (error) {
      logger.error('bot worker tick failed', {
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async #reportStatus(): Promise<void> {
    const { whatsapp, settings, clock } = this.#deps;
    const status = whatsapp.status();
    const fingerprint = `${status.connected}|${status.paired}|${status.meJid ?? ''}`;
    if (fingerprint === this.#lastStatusFingerprint) return;
    this.#lastStatusFingerprint = fingerprint;
    await settings.set(
      SETTING_KEYS.botStatus,
      JSON.stringify({ ...status, updatedAt: clock.now() })
    );
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    await this.#deps.whatsapp.disconnect().catch(() => undefined);
    await this.#deps.lease.release(this.#deps.instanceId).catch(() => undefined);
  }
}

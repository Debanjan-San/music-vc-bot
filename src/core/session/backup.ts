import { KeyRing, open, seal } from '../crypto/envelope.ts';
import { ENVELOPE_AAD } from '../../shared/constants.ts';
import type { Clock } from '../../shared/clock.ts';
import type { SessionBackupRepository } from '../../ports/repositories.ts';

/**
 * Encrypted WhatsApp credential snapshots stored in Postgres.
 *
 * The live auth/signal state lives in the zapo Postgres store; this backup is
 * a disaster-recovery copy that can be restored on a new host. The plaintext
 * never leaves this class and is never logged.
 */
export class SessionBackupService {
  readonly #repo: SessionBackupRepository;
  readonly #keyRing: KeyRing;
  readonly #clock: Clock;

  constructor(deps: {
    repo: SessionBackupRepository;
    keyRing: KeyRing;
    clock: Clock;
  }) {
    this.#repo = deps.repo;
    this.#keyRing = deps.keyRing;
    this.#clock = deps.clock;
  }

  async save(credentials: Uint8Array): Promise<void> {
    if (credentials.length === 0) throw new Error('cannot back up empty credentials');
    const sealed = seal(credentials, this.#keyRing, ENVELOPE_AAD.sessionBackup);
    await this.#repo.save(sealed, this.#keyRing.primaryId, this.#clock.now());
  }

  async restore(): Promise<Buffer | null> {
    const record = await this.#repo.latest();
    if (!record) return null;
    return open(record.sealed, this.#keyRing, ENVELOPE_AAD.sessionBackup);
  }
}

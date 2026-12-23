import type { PairingStatus } from '../core/pairing/machine.ts';
import type { Lease } from '../core/session/lease.ts';

/** 'idle' only exists in the UI state machine; rows always have a real status. */
export type PersistedPairingStatus = Exclude<PairingStatus, 'idle'>;

export interface PairingRecord {
  readonly id: string;
  readonly phone: string;
  readonly status: PersistedPairingStatus;
  readonly code: string | null;
  readonly codeExpiresAt: number | null;
  readonly attempts: number;
  readonly nextRequestAt: number;
  readonly lastError: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PairingPatch {
  readonly status?: PersistedPairingStatus;
  readonly code?: string | null;
  readonly codeExpiresAt?: number | null;
  readonly attempts?: number;
  readonly nextRequestAt?: number;
  readonly lastError?: string | null;
}

export interface PairingRepository {
  latest(): Promise<PairingRecord | null>;
  active(): Promise<PairingRecord | null>;
  create(phone: string, now: number): Promise<PairingRecord>;
  update(id: string, patch: PairingPatch, now: number): Promise<PairingRecord | null>;
  remove(id: string): Promise<boolean>;
}

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<Readonly<Record<string, string>>>;
}

export interface SessionBackupRecord {
  readonly id: string;
  readonly keyId: string;
  readonly sealed: Uint8Array;
  readonly createdAt: number;
}

export interface SessionBackupRepository {
  save(sealed: Uint8Array, keyId: string, now: number): Promise<void>;
  latest(): Promise<SessionBackupRecord | null>;
}

export interface LeaseRepository {
  get(): Promise<Lease | null>;
  tryAcquire(holder: string, now: number, ttlMs: number): Promise<Lease | null>;
  renew(holder: string, now: number, ttlMs: number): Promise<Lease | null>;
  release(holder: string): Promise<void>;
}

export interface SqlQueryResult<Row> {
  readonly rows: readonly Row[];
  readonly rowCount: number;
}

/** Minimal SQL surface so repositories stay driver-agnostic and testable. */
export interface SqlClient {
  query<Row extends Record<string, unknown>>(
    text: string,
    params?: readonly unknown[]
  ): Promise<SqlQueryResult<Row>>;
}

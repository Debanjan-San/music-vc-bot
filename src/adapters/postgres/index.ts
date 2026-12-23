import type {
  LeaseRepository,
  PairingRepository,
  SessionBackupRepository,
  SettingsRepository,
} from '../../ports/repositories.ts';
import { createPgSqlClient } from './client.ts';
import { PgLeaseRepository } from './leaseRepository.ts';
import { PgPairingRepository } from './pairingRepository.ts';
import { PgSessionBackupRepository } from './sessionBackupRepository.ts';
import { PgSettingsRepository } from './settingsRepository.ts';

export interface PostgresRepositories {
  readonly pairing: PairingRepository;
  readonly settings: SettingsRepository;
  readonly sessionBackup: SessionBackupRepository;
  readonly lease: LeaseRepository;
  readonly close: () => Promise<void>;
}

export async function openPostgresRepositories(options: {
  databaseUrl: string;
  ssl: boolean;
  maxConnections?: number;
}): Promise<PostgresRepositories> {
  const sql = await createPgSqlClient({
    connectionString: options.databaseUrl,
    ssl: options.ssl,
    ...(options.maxConnections !== undefined ? { maxConnections: options.maxConnections } : {}),
  });
  return {
    pairing: new PgPairingRepository(sql),
    settings: new PgSettingsRepository(sql),
    sessionBackup: new PgSessionBackupRepository(sql),
    lease: new PgLeaseRepository(sql),
    close: () => sql.close(),
  };
}

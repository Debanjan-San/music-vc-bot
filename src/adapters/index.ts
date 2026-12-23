import type { Logger } from '../shared/logger.ts';
import type {
  LeaseRepository,
  PairingRepository,
  SessionBackupRepository,
  SettingsRepository,
} from '../ports/repositories.ts';
import { createMemoryRepositories } from './memory/repositories.ts';
import { openPostgresRepositories } from './postgres/index.ts';

export interface RepositoryBundle {
  readonly pairing: PairingRepository;
  readonly settings: SettingsRepository;
  readonly sessionBackup: SessionBackupRepository;
  readonly lease: LeaseRepository;
  readonly close: () => Promise<void>;
}

export async function openRepositories(options: {
  databaseUrl: string | null;
  databaseSsl: boolean;
  logger: Logger;
}): Promise<RepositoryBundle> {
  if (options.databaseUrl) {
    options.logger.info('using Postgres repositories');
    return openPostgresRepositories({
      databaseUrl: options.databaseUrl,
      ssl: options.databaseSsl,
    });
  }
  options.logger.warn('DATABASE_URL is not set: using in-memory repositories (dev only)');
  const memory = createMemoryRepositories();
  return {
    pairing: memory.pairing,
    settings: memory.settings,
    sessionBackup: memory.sessionBackup,
    lease: memory.lease,
    close: async () => undefined,
  };
}

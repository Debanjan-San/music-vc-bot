import { KeyRing, parseKeyRing } from './core/crypto/envelope.ts';
import { parseLogLevel } from './shared/logger.ts';
import type { LogLevel } from './shared/logger.ts';

export type AppMode = 'all' | 'bot' | 'web';

export interface AppConfig {
  readonly appMode: AppMode;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly databaseSsl: boolean;
  readonly keyRing: KeyRing | null;
  readonly commandPrefix: string;
  readonly logLevel: LogLevel;
  readonly maxConcurrentCalls: number;
}

function intEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function boolEnv(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`${key} must be a boolean`);
}

function modeEnv(env: NodeJS.ProcessEnv): AppMode {
  const raw = env.APP_MODE?.trim().toLowerCase() ?? 'all';
  if (raw === 'all' || raw === 'bot' || raw === 'web') return raw;
  throw new Error('APP_MODE must be all, bot or web');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = intEnv(env, 'PORT', 3000, 0, 65_535);
  const primaryKeyId = env.SESSION_ENCRYPTION_PRIMARY_KEY_ID?.trim() || 'k1';
  const keySpec = env.SESSION_ENCRYPTION_KEYS?.trim();
  const keyRing = keySpec ? parseKeyRing(primaryKeyId, keySpec) : null;

  const prefix = env.COMMAND_PREFIX?.trim() || '.';
  if (prefix.length > 3 || /\s/.test(prefix)) {
    throw new Error('COMMAND_PREFIX must be 1 to 3 characters without spaces');
  }

  return {
    appMode: modeEnv(env),
    port,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    databaseSsl: boolEnv(env, 'DATABASE_SSL', false),
    keyRing,
    commandPrefix: prefix,
    logLevel: parseLogLevel(env.LOG_LEVEL),
    maxConcurrentCalls: intEnv(env, 'VOIP_MAX_CONCURRENT_CALLS', 1, 1, 10),
  };
}

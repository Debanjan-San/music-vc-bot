import { KeyRing, parseKeyRing } from './core/crypto/envelope.ts';
import { normalizePhoneNumber } from './shared/phone.ts';
import { parseLogLevel } from './shared/logger.ts';
import type { LogLevel } from './shared/logger.ts';

export type AppMode = 'all' | 'bot' | 'web';

export interface AppConfig {
  readonly appMode: AppMode;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly databaseSsl: boolean;
  readonly keyRing: KeyRing | null;
  readonly botNumber: string | null;
  readonly botName: string;
  readonly commandPrefix: string;
  readonly logLevel: LogLevel;
  readonly limits: {
    readonly maxQueueTracks: number;
    readonly maxTrackSeconds: number;
    readonly maxConcurrentCalls: number;
    readonly musicIdleLeaveSeconds: number;
  };
  readonly youtubeCookieFile: string | null;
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

  const rawBotNumber = env.BOT_NUMBER?.trim();
  const botNumber = rawBotNumber ? normalizePhoneNumber(rawBotNumber) : null;
  if (rawBotNumber && !botNumber) {
    throw new Error('BOT_NUMBER must be an international number, digits only');
  }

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
    botNumber,
    botName: env.BOT_NAME?.trim() || 'Music Bot',
    commandPrefix: prefix,
    logLevel: parseLogLevel(env.LOG_LEVEL),
    limits: {
      maxQueueTracks: intEnv(env, 'MAX_QUEUE_TRACKS', 25, 1, 500),
      maxTrackSeconds: intEnv(env, 'MAX_TRACK_SECONDS', 600, 30, 7200),
      maxConcurrentCalls: intEnv(env, 'VOIP_MAX_CONCURRENT_CALLS', 1, 1, 10),
      musicIdleLeaveSeconds: intEnv(env, 'MUSIC_IDLE_LEAVE_SECONDS', 300, 30, 3600),
    },
    youtubeCookieFile: env.YOUTUBE_COOKIE_FILE?.trim() || null,
  };
}

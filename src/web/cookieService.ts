import { openFromString, sealToString } from '../core/crypto/envelope.ts';
import type { KeyRing } from '../core/crypto/envelope.ts';
import { validateYoutubeCookieFile } from '../core/youtube/cookies.ts';
import type { CookieSummary, CookieValidation } from '../core/youtube/cookies.ts';
import { ENVELOPE_AAD, SETTING_KEYS } from '../shared/constants.ts';
import type { Clock } from '../shared/clock.ts';
import type { SettingsRepository } from '../ports/repositories.ts';

export interface CookieMeta {
  readonly updatedAt: number;
  readonly keyId: string;
  readonly summary: CookieSummary;
}

export interface CookieStatus {
  readonly configured: boolean;
  readonly meta: CookieMeta | null;
}

function isCookieSummary(value: unknown): value is CookieSummary {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['total'] === 'number' &&
    typeof record['youtube'] === 'number' &&
    typeof record['hasAuth'] === 'boolean' &&
    Array.isArray(record['domains']) &&
    record['domains'].every((domain) => typeof domain === 'string')
  );
}

function parseMeta(raw: string | null): CookieMeta | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const { updatedAt, keyId, summary } = record;
    if (typeof updatedAt !== 'number' || typeof keyId !== 'string') return null;
    if (!isCookieSummary(summary)) return null;
    return { updatedAt, keyId, summary };
  } catch {
    return null;
  }
}

/**
 * Stores the one shared YouTube cookie encrypted at rest.
 * The plaintext is only exposed through load(), which the resolver uses.
 */
export class YoutubeCookieService {
  readonly #settings: SettingsRepository;
  readonly #keyRing: KeyRing | null;
  readonly #clock: Clock;

  constructor(deps: { settings: SettingsRepository; keyRing: KeyRing | null; clock: Clock }) {
    this.#settings = deps.settings;
    this.#keyRing = deps.keyRing;
    this.#clock = deps.clock;
  }

  async save(raw: string): Promise<CookieValidation> {
    if (!this.#keyRing) {
      return { ok: false, reason: 'encryption is not configured (SESSION_ENCRYPTION_KEYS)' };
    }
    const validation = validateYoutubeCookieFile(raw);
    if (!validation.ok) return validation;
    const sealed = sealToString(
      Buffer.from(validation.normalized, 'utf8'),
      this.#keyRing,
      ENVELOPE_AAD.youtubeCookie
    );
    const meta: CookieMeta = {
      updatedAt: this.#clock.now(),
      keyId: this.#keyRing.primaryId,
      summary: validation.summary,
    };
    await this.#settings.set(SETTING_KEYS.youtubeCookieSealed, sealed);
    await this.#settings.set(SETTING_KEYS.youtubeCookieMeta, JSON.stringify(meta));
    return validation;
  }

  async load(): Promise<string | null> {
    if (!this.#keyRing) return null;
    const sealed = await this.#settings.get(SETTING_KEYS.youtubeCookieSealed);
    if (!sealed) return null;
    const plaintext = openFromString(sealed, this.#keyRing, ENVELOPE_AAD.youtubeCookie);
    return plaintext.toString('utf8');
  }

  async status(): Promise<CookieStatus> {
    const sealed = await this.#settings.get(SETTING_KEYS.youtubeCookieSealed);
    const meta = parseMeta(await this.#settings.get(SETTING_KEYS.youtubeCookieMeta));
    return { configured: sealed !== null, meta };
  }

  async clear(): Promise<boolean> {
    const removedSealed = await this.#settings.delete(SETTING_KEYS.youtubeCookieSealed);
    await this.#settings.delete(SETTING_KEYS.youtubeCookieMeta);
    return removedSealed;
  }
}

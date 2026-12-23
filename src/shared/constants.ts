export const SETTING_KEYS = {
  youtubeCookieSealed: 'youtube.cookie.sealed',
  youtubeCookieMeta: 'youtube.cookie.meta',
  botStatus: 'bot.status',
  botNumber: 'bot.number',
  sessionResetRequested: 'session.reset.requested',
} as const;

export const ENVELOPE_AAD = {
  sessionBackup: 'whatsapp-session-backup',
  youtubeCookie: 'youtube-cookie',
} as const;

export const PAIRING_POLL_MS = 2_000;
export const LEASE_TTL_MS = 45_000;
export const LEASE_RENEW_MS = 15_000;

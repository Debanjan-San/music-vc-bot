export const SETTING_KEYS = {
  youtubeCookieSealed: 'youtube.cookie.sealed',
  youtubeCookieMeta: 'youtube.cookie.meta',
  botStatus: 'bot.status',
  botNumber: 'bot.number',
  sessionResetRequested: 'session.reset.requested',
} as const;

export const ENVELOPE_AAD = {
  youtubeCookie: 'youtube-cookie',
} as const;

export const PAIRING_POLL_MS = 2_000;
export const LEASE_TTL_MS = 45_000;

/**
 * Netscape cookies.txt handling for the single shared YouTube cookie.
 *
 * The raw file is a credential. It is validated and normalised here, then
 * sealed with the envelope key ring before it touches Postgres. Nothing in
 * this module logs cookie values.
 */

export const MAX_COOKIE_BYTES = 512 * 1024;

const YOUTUBE_DOMAINS = ['youtube.com', 'google.com', 'googlevideo.com'] as const;

const AUTH_COOKIE_NAMES: ReadonlySet<string> = new Set([
  'SID',
  'SSID',
  'HSID',
  'APISID',
  'SAPISID',
  'LOGIN_INFO',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
]);

export interface NetscapeCookie {
  readonly domain: string;
  readonly includeSubdomains: boolean;
  readonly path: string;
  readonly secure: boolean;
  readonly expires: number;
  readonly name: string;
  readonly value: string;
  readonly httpOnly: boolean;
}

export interface CookieSummary {
  readonly total: number;
  readonly youtube: number;
  readonly hasAuth: boolean;
  readonly domains: readonly string[];
}

export type CookieValidation =
  | { readonly ok: true; readonly summary: CookieSummary; readonly normalized: string }
  | { readonly ok: false; readonly reason: string };

function isYoutubeDomain(domain: string): boolean {
  const clean = domain.replace(/^\./, '').toLowerCase();
  return YOUTUBE_DOMAINS.some((base) => clean === base || clean.endsWith(`.${base}`));
}

function hasControlChars(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value);
}

export function parseNetscapeCookies(text: string): {
  cookies: NetscapeCookie[];
  skipped: number;
} {
  const cookies: NetscapeCookie[] = [];
  let skipped = 0;

  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!rawLine.trim()) continue;
    let line = rawLine;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const fields = line.split('\t');
    if (fields.length !== 7) {
      skipped += 1;
      continue;
    }
    const [domain, includeSubdomains, path, secure, expires, name, value] = fields;
    if (
      domain === undefined ||
      includeSubdomains === undefined ||
      path === undefined ||
      secure === undefined ||
      expires === undefined ||
      name === undefined ||
      value === undefined
    ) {
      skipped += 1;
      continue;
    }
    const expiry = Number(expires);
    if (
      !domain ||
      !name ||
      hasControlChars(name) ||
      hasControlChars(value) ||
      !Number.isFinite(expiry)
    ) {
      skipped += 1;
      continue;
    }
    cookies.push({
      domain: domain.toLowerCase(),
      includeSubdomains: includeSubdomains.toUpperCase() === 'TRUE',
      path,
      secure: secure.toUpperCase() === 'TRUE',
      expires: expiry,
      name,
      value,
      httpOnly,
    });
  }

  return { cookies, skipped };
}

export function summarizeCookies(cookies: readonly NetscapeCookie[]): CookieSummary {
  const domains = [...new Set(cookies.map((cookie) => cookie.domain))].sort();
  const youtubeCookies = cookies.filter((cookie) => isYoutubeDomain(cookie.domain));
  return {
    total: cookies.length,
    youtube: youtubeCookies.length,
    hasAuth: youtubeCookies.some((cookie) => AUTH_COOKIE_NAMES.has(cookie.name)),
    domains,
  };
}

/**
 * Validates a pasted/uploaded cookie file and returns a normalised version
 * containing only YouTube/Google related cookies, deduplicated by
 * domain+path+name (last one wins).
 */
export function validateYoutubeCookieFile(text: string): CookieValidation {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes === 0) return { ok: false, reason: 'cookie file is empty' };
  if (bytes > MAX_COOKIE_BYTES) {
    return { ok: false, reason: `cookie file is larger than ${MAX_COOKIE_BYTES} bytes` };
  }
  if (text.includes('\u0000')) {
    return { ok: false, reason: 'cookie file contains NUL bytes' };
  }

  const parsed = parseNetscapeCookies(text);
  if (parsed.cookies.length === 0) {
    return {
      ok: false,
      reason: 'no valid Netscape cookie lines found (expected 7 tab separated fields)',
    };
  }

  const relevant = parsed.cookies.filter((cookie) => isYoutubeDomain(cookie.domain));
  if (relevant.length === 0) {
    return { ok: false, reason: 'no youtube.com or google.com cookies found' };
  }

  const deduped = new Map<string, NetscapeCookie>();
  for (const cookie of relevant) {
    deduped.set(`${cookie.domain}\t${cookie.path}\t${cookie.name}`, cookie);
  }
  const cookies = [...deduped.values()];
  const summary = summarizeCookies(cookies);
  if (!summary.hasAuth) {
    return {
      ok: false,
      reason: 'no YouTube login cookie found (export while signed in to YouTube)',
    };
  }

  const lines = cookies.map((cookie) => {
    const domain = cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain;
    return [
      domain,
      cookie.includeSubdomains ? 'TRUE' : 'FALSE',
      cookie.path,
      cookie.secure ? 'TRUE' : 'FALSE',
      String(cookie.expires),
      cookie.name,
      cookie.value,
    ].join('\t');
  });

  return {
    ok: true,
    summary,
    normalized: `# Netscape HTTP Cookie File\n${lines.join('\n')}\n`,
  };
}

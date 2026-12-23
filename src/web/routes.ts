import { MAX_COOKIE_BYTES } from '../core/youtube/cookies.ts';
import { SETTING_KEYS } from '../shared/constants.ts';
import { composePhoneNumber } from '../shared/phone.ts';
import type { Clock } from '../shared/clock.ts';
import type { Logger } from '../shared/logger.ts';
import type { SettingsRepository } from '../ports/repositories.ts';
import type { PairingService } from '../core/pairing/broker.ts';
import type { YoutubeCookieService } from './cookieService.ts';
import { HttpError, Router } from './router.ts';
import {
  asRecord,
  readJson,
  readText,
  sendHtml,
  sendJson,
  sendText,
  stringField,
} from './http.ts';
import { APP_CSS, cookiePage, pairingPage, statusPage } from './pages.ts';

export interface WebDeps {
  readonly pairingService: PairingService;
  readonly cookieService: YoutubeCookieService;
  readonly settings: SettingsRepository;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly startedAt: number;
  /** Called after the shared cookie is saved or deleted (same-process mode). */
  readonly onCookieChanged?: () => Promise<void>;
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Owner console: pair the bot, watch the session, reset it, manage the one
 * shared YouTube cookie. It has no login of its own, so do not expose the URL
 * publicly without access control (see docs/DEPLOY.md).
 */
export function buildRouter(deps: WebDeps): Router {
  const router = new Router();

  router
    .get('/', async (ctx) => {
      sendHtml(ctx.res, 200, pairingPage());
    })
    .get('/assets/app.css', async (ctx) => {
      sendText(ctx.res, 200, APP_CSS, 'text/css; charset=utf-8', 'public, max-age=3600');
    })
    .get('/healthz', async (ctx) => {
      sendJson(ctx.res, 200, {
        ok: true,
        service: 'music-vc-bot',
        uptimeSec: Math.floor((deps.clock.now() - deps.startedAt) / 1000),
      });
    })
    .get('/cookie', async (ctx) => {
      const status = await deps.cookieService.status();
      sendHtml(
        ctx.res,
        200,
        cookiePage({
          configured: status.configured,
        })
      );
    })
    .get('/status', async (ctx) => {
      sendHtml(ctx.res, 200, statusPage());
    })
    .get('/api/pairing/current', async (ctx) => {
      sendJson(ctx.res, 200, { pairing: await deps.pairingService.current() });
    })
    .post('/api/pairing/start', async (ctx) => {
      const body = asRecord(await readJson(ctx.req));
      const phone = body ? stringField(body, 'phone') : null;
      const countryCode = body ? stringField(body, 'countryCode') : null;
      const fullPhone = phone && countryCode ? composePhoneNumber(countryCode, phone) : phone;
      if (!fullPhone) throw new HttpError(400, 'phone is required');
      const result = await deps.pairingService.start(fullPhone);
      if (!result.ok) {
        const status = result.retryAt ? 429 : result.reason === 'invalid phone number' ? 400 : 409;
        sendJson(ctx.res, status, { error: result.reason, retryAt: result.retryAt ?? null });
        return;
      }
      sendJson(ctx.res, 200, { ok: true, pairing: result.record });
    })
    .post('/api/pairing/refresh', async (ctx) => {
      const result = await deps.pairingService.refresh();
      if (!result.ok) {
        sendJson(ctx.res, result.retryAt ? 429 : 404, {
          error: result.reason,
          retryAt: result.retryAt ?? null,
        });
        return;
      }
      sendJson(ctx.res, 200, { ok: true, pairing: result.record });
    })
    .post('/api/pairing/cancel', async (ctx) => {
      sendJson(ctx.res, 200, { ok: true, cancelled: await deps.pairingService.cancel() });
    })
    .post('/api/session/reset', async (ctx) => {
      // The worker polls this flag and performs the real logout.
      await deps.pairingService.cancel();
      await deps.settings.set(
        SETTING_KEYS.sessionResetRequested,
        String(deps.clock.now())
      );
      sendJson(ctx.res, 200, { ok: true });
    })
    .get('/api/cookie', async (ctx) => {
      sendJson(ctx.res, 200, await deps.cookieService.status());
    })
    .post('/api/cookie', async (ctx) => {
      const raw = await readText(ctx.req, MAX_COOKIE_BYTES + 8 * 1024);
      const result = await deps.cookieService.save(raw);
      if (!result.ok) {
        sendJson(ctx.res, 400, { error: result.reason });
        return;
      }
      await deps.onCookieChanged?.();
      sendJson(ctx.res, 200, { ok: true, summary: result.summary });
    })
    .delete('/api/cookie', async (ctx) => {
      const deleted = await deps.cookieService.clear();
      await deps.onCookieChanged?.();
      sendJson(ctx.res, 200, { ok: true, deleted });
    })
    .get('/api/status', async (ctx) => {
      const bot = parseJsonObject(await deps.settings.get(SETTING_KEYS.botStatus));
      const pairing = await deps.pairingService.current();
      sendJson(ctx.res, 200, {
        bot,
        pairing,
        uptimeSec: Math.floor((deps.clock.now() - deps.startedAt) / 1000),
      });
    });

  return router;
}

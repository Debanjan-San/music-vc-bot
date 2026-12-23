import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryPairingRepository, MemorySettingsRepository } from '../src/adapters/memory/repositories.ts';
import { PairingService } from '../src/core/pairing/broker.ts';
import { KeyRing } from '../src/core/crypto/envelope.ts';
import { SETTING_KEYS } from '../src/shared/constants.ts';
import { FakeClock } from '../src/shared/clock.ts';
import { createLogger } from '../src/shared/logger.ts';
import { YoutubeCookieService } from '../src/web/cookieService.ts';
import { startWebServer } from '../src/web/server.ts';

const clock = new FakeClock(1_700_000_000_000);
const settings = new MemorySettingsRepository();
const pairingRepo = new MemoryPairingRepository();
const pairingService = new PairingService({ repo: pairingRepo, clock });
const keyRing = new KeyRing('k1', [{ id: 'k1', key: Buffer.alloc(32, 7) }]);
const cookieService = new YoutubeCookieService({ settings, keyRing, clock });
const web = await startWebServer(
  {
    pairingService,
    cookieService,
    settings,
    clock,
    logger: createLogger('silent'),
    startedAt: clock.now(),
  },
  0,
  '127.0.0.1'
);
const base = `http://127.0.0.1:${web.port}`;

const VALID_COOKIE = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret-sid',
  '.youtube.com\tTRUE\t/\tFALSE\t1893456000\tPREF\tpref-value',
].join('\n');

after(async () => {
  await web.close();
});

test('health check is public', async () => {
  const response = await fetch(`${base}/healthz`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; service: string };
  assert.equal(body.ok, true);
  assert.equal(body.service, 'music-vc-bot');
});

test('pairing page renders with the country search and code tiles', async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Link your bot/);
  assert.match(html, /id="country-btn"/);
  assert.match(html, /id="country-search"/);
  assert.match(html, /"name":"India"/);
  assert.match(html, /id="copy-btn"/);
  assert.match(html, /id="code-tiles"/);
  assert.match(html, /id="reset-btn"/);
  assert.match(html, /app\.css\?v=[a-f0-9]+/);
});

test('pairing start and current round trip', async () => {
  const start = await fetch(`${base}/api/pairing/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: '555 123 4567', countryCode: '1' }),
  });
  assert.equal(start.status, 200);
  const started = (await start.json()) as { pairing: { phone: string; status: string } };
  assert.equal(started.pairing.phone, '15551234567');
  assert.equal(started.pairing.status, 'queued');

  const current = await fetch(`${base}/api/pairing/current`);
  assert.equal(current.status, 200);
  const body = (await current.json()) as { pairing: { phone: string } };
  assert.equal(body.pairing.phone, '15551234567');

  const invalid = await fetch(`${base}/api/pairing/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: 'abc' }),
  });
  assert.equal(invalid.status, 400);
});

test('status endpoint reports the bot and the latest pairing', async () => {
  const response = await fetch(`${base}/api/status`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    bot: unknown;
    pairing: { phone: string } | null;
    uptimeSec: number;
  };
  assert.equal(body.bot, null);
  assert.equal(body.pairing?.phone, '15551234567');
  assert.equal(typeof body.uptimeSec, 'number');
});

test('session reset cancels pairing and flags the worker', async () => {
  const response = await fetch(`${base}/api/session/reset`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal(await pairingRepo.active(), null);
  assert.notEqual(await settings.get(SETTING_KEYS.sessionResetRequested), null);
});

test('cookie upload validates, encrypts at rest and never echoes the secret', async () => {
  const invalid = await fetch(`${base}/api/cookie`, { method: 'POST', body: 'not a cookie file' });
  assert.equal(invalid.status, 400);

  const upload = await fetch(`${base}/api/cookie`, { method: 'POST', body: VALID_COOKIE });
  assert.equal(upload.status, 200);
  const uploaded = (await upload.json()) as { summary: { total: number; hasAuth: boolean } };
  assert.equal(uploaded.summary.total, 2);
  assert.equal(uploaded.summary.hasAuth, true);

  const sealed = await settings.get(SETTING_KEYS.youtubeCookieSealed);
  assert.ok(sealed);
  const decoded = Buffer.from(sealed, 'base64').toString('utf8');
  assert.equal(decoded.includes('secret-sid'), false);
  const loaded = await cookieService.load();
  assert.match(loaded ?? '', /secret-sid/);

  const status = await fetch(`${base}/api/cookie`);
  const statusBody = await status.text();
  assert.equal(statusBody.includes('secret-sid'), false);
  assert.match(statusBody, /"configured":true/);

  const removed = await fetch(`${base}/api/cookie`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const removedBody = (await removed.json()) as { deleted: boolean };
  assert.equal(removedBody.deleted, true);
});

test('cookie page renders without a login', async () => {
  const response = await fetch(`${base}/cookie`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /YouTube cookie/);
  assert.equal(html.includes('Admin login'), false);
});

test('static css and 404 handling', async () => {
  const css = await fetch(`${base}/assets/app.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);

  const page = await fetch(`${base}/nope`);
  assert.equal(page.status, 404);
  assert.match(await page.text(), /404/);

  const api = await fetch(`${base}/api/nope`);
  assert.equal(api.status, 404);
  const body = (await api.json()) as { error: string };
  assert.equal(body.error, 'not found');
});

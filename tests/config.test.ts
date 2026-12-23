import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { KeyRing } from '../src/core/crypto/envelope.ts';

const KEY = Buffer.alloc(32, 1).toString('base64');

test('defaults are dev friendly', () => {
  const config = loadConfig({});
  assert.equal(config.appMode, 'all');
  assert.equal(config.port, 3000);
  assert.equal(config.databaseUrl, null);
  assert.equal(config.keyRing, null);
  assert.equal(config.commandPrefix, '.');
  assert.equal(config.limits.maxConcurrentCalls, 1);
  assert.equal(config.logLevel, 'info');
});

test('parses a key ring and bot number', () => {
  const config = loadConfig({
    SESSION_ENCRYPTION_KEYS: `k1:${KEY}`,
    SESSION_ENCRYPTION_PRIMARY_KEY_ID: 'k1',
    BOT_NUMBER: '+1 (555) 123-4567',
    DATABASE_URL: 'postgres://example',
    DATABASE_SSL: 'true',
    APP_MODE: 'web',
  });
  assert.ok(config.keyRing instanceof KeyRing);
  assert.equal(config.botNumber, '15551234567');
  assert.equal(config.databaseSsl, true);
  assert.equal(config.appMode, 'web');
});

test('rejects invalid values early', () => {
  assert.throws(() => loadConfig({ PORT: 'nope' }), /PORT/);
  assert.throws(() => loadConfig({ APP_MODE: 'worker' }), /APP_MODE/);
  assert.throws(() => loadConfig({ BOT_NUMBER: 'abc' }), /BOT_NUMBER/);
  assert.throws(() => loadConfig({ COMMAND_PREFIX: '....' }), /COMMAND_PREFIX/);
  assert.throws(() => loadConfig({ DATABASE_SSL: 'maybe' }), /DATABASE_SSL/);
  assert.throws(() => loadConfig({ SESSION_ENCRYPTION_KEYS: 'k1:short' }), /32 bytes/);
});

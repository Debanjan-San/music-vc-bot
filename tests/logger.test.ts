import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redactFields } from '../src/shared/logger.ts';

test('redacts secret-looking fields at any depth', () => {
  const redacted = redactFields({
    phone: '+15551234567',
    adminToken: 'super-secret',
    nested: { youtubeCookie: 'SID=abc', ok: true },
    list: [{ apiKey: 'k' }, { plain: 1 }],
  });
  assert.equal(redacted['phone'], '+15551234567');
  assert.equal(redacted['adminToken'], '[redacted]');
  assert.deepEqual(redacted['nested'], { youtubeCookie: '[redacted]', ok: true });
  assert.deepEqual(redacted['list'], [{ apiKey: '[redacted]' }, { plain: 1 }]);
});

test('handles circular objects', () => {
  const value: Record<string, unknown> = { name: 'loop' };
  value['self'] = value;
  const redacted = redactFields({ value });
  assert.deepEqual(redacted['value'], { name: 'loop', self: '[circular]' });
});

test('child loggers inherit bindings without throwing', () => {
  const logger = createLogger('silent', { service: 'test' });
  const child = logger.child({ component: 'pairing' });
  child.info('nothing is printed at silent level');
  assert.equal(child.level, 'silent');
});

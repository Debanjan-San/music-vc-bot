import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  EnvelopeError,
  KeyRing,
  open,
  openFromString,
  parseKeyRing,
  seal,
  sealToString,
} from '../src/core/crypto/envelope.ts';

const key1 = randomBytes(32);
const key2 = randomBytes(32);
const ring = new KeyRing('k1', [
  { id: 'k1', key: key1 },
  { id: 'k2', key: key2 },
]);

test('round trips plaintext with the primary key', () => {
  const plaintext = Buffer.from('session credentials');
  const sealed = seal(plaintext, ring, 'ctx');
  assert.deepEqual(open(sealed, ring, 'ctx'), plaintext);
});

test('round trips through base64 strings', () => {
  const sealed = sealToString(Buffer.from('cookie material'), ring, 'youtube-cookie');
  assert.equal(openFromString(sealed, ring, 'youtube-cookie').toString(), 'cookie material');
});

test('rejects a different AAD context', () => {
  const sealed = seal(Buffer.from('secret'), ring, 'session-backup');
  assert.throws(() => open(sealed, ring, 'youtube-cookie'), EnvelopeError);
});

test('rejects tampered ciphertext', () => {
  const sealed = seal(Buffer.from('secret value'), ring, 'ctx');
  const last = sealed.length - 1;
  sealed[last] = (sealed[last] ?? 0) ^ 0xff;
  assert.throws(() => open(sealed, ring, 'ctx'), EnvelopeError);
});

test('rejects an unknown key id', () => {
  const otherRing = new KeyRing('k9', [{ id: 'k9', key: randomBytes(32) }]);
  const sealed = seal(Buffer.from('secret'), otherRing, 'ctx');
  assert.throws(() => open(sealed, ring, 'ctx'), /unknown key id/);
});

test('rejects truncated envelopes', () => {
  assert.throws(() => open(Buffer.from('MVB1'), ring, 'ctx'), EnvelopeError);
});

test('parseKeyRing supports rotation specs', () => {
  const rotated = parseKeyRing(
    'k2',
    `k1:${key1.toString('base64')},k2:${key2.toString('base64')}`
  );
  assert.equal(rotated.primaryId, 'k2');
  assert.equal(rotated.has('k1'), true);
  const sealed = seal(Buffer.from('rotated'), rotated, 'ctx');
  assert.equal(open(sealed, rotated, 'ctx').toString(), 'rotated');
});

test('parseKeyRing rejects wrong key sizes', () => {
  assert.throws(
    () => parseKeyRing('k1', `k1:${Buffer.alloc(16).toString('base64')}`),
    /must be 32 bytes/
  );
});

test('constructor rejects duplicate ids and a missing primary', () => {
  assert.throws(
    () =>
      new KeyRing('k1', [
        { id: 'k1', key: key1 },
        { id: 'k1', key: key2 },
      ]),
    /duplicate key id/
  );
  assert.throws(() => new KeyRing('nope', [{ id: 'k1', key: key1 }]), /primary key id/);
});

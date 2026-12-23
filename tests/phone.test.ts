import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPhoneNumber, normalizePhoneNumber, composePhoneNumber } from '../src/shared/phone.ts';

test('normalises common international formats', () => {
  assert.equal(normalizePhoneNumber('+1 (555) 123-4567'), '15551234567');
  assert.equal(normalizePhoneNumber('91 98765 43210'), '919876543210');
  assert.equal(normalizePhoneNumber(' 447700900123 '), '447700900123');
});

test('rejects implausible numbers', () => {
  assert.equal(normalizePhoneNumber('123'), null);
  assert.equal(normalizePhoneNumber('0123456789'), null);
  assert.equal(normalizePhoneNumber('+1234567890123456'), null);
  assert.equal(normalizePhoneNumber('call me'), null);
  assert.equal(normalizePhoneNumber(''), null);
});

test('masks the middle of a number', () => {
  assert.equal(maskPhoneNumber('15551234567'), '+1555123****');
  assert.equal(maskPhoneNumber('123'), '+123');
});

test('composes international numbers from a dial code and a local number', () => {
  assert.equal(composePhoneNumber('91', '98765 43210'), '919876543210');
  assert.equal(composePhoneNumber('+91', '09876543210'), '919876543210');
  // A pasted full number must not get the code twice.
  assert.equal(composePhoneNumber('91', '919876543210'), '919876543210');
  assert.equal(composePhoneNumber('44', '07911 123456'), '447911123456');
  assert.equal(composePhoneNumber('', '9876543210'), null);
  assert.equal(composePhoneNumber('91', ''), null);
});

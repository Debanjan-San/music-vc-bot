import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CODE_TTL_MS,
  MAX_RETRY_MS,
  MIN_REQUEST_INTERVAL_MS,
  canStartPairing,
  initialPairingState,
  reducePairing,
  retryDelayMs,
  settlePairing,
} from '../src/core/pairing/machine.ts';
import type { PairingState } from '../src/core/pairing/machine.ts';

function queued(now = 0): PairingState {
  return reducePairing(initialPairingState(now), { type: 'request', phone: '+15551234567' }, now);
}

test('request moves idle to queued and is immediately requestable', () => {
  const state = queued(1000);
  assert.equal(state.status, 'queued');
  assert.equal(state.phone, '+15551234567');
  assert.equal(canStartPairing(state, 1000), true);
});

test('duplicate requests do not reset the state', () => {
  const state = queued(1000);
  assert.deepEqual(
    reducePairing(state, { type: 'request', phone: '+15551234567' }, 2000),
    state
  );
});

test('a different number cannot hijack an active pairing', () => {
  const state = queued(1000);
  assert.equal(
    reducePairing(state, { type: 'request', phone: '+15559999999' }, 2000).phone,
    '+15551234567'
  );
});

test('issued code starts the request cooldown and counts the attempt', () => {
  const now = 10_000;
  const state = reducePairing(
    queued(now),
    { type: 'code-issued', code: 'ABCD1234', expiresAt: now + DEFAULT_CODE_TTL_MS },
    now
  );
  assert.equal(state.status, 'code');
  assert.equal(state.code, 'ABCD1234');
  assert.equal(state.attempts, 1);
  assert.equal(state.nextRequestAt, now + MIN_REQUEST_INTERVAL_MS);
  assert.equal(canStartPairing(state, now + 1000), false);
});

test('code-issued is ignored when nothing was requested', () => {
  const idle = initialPairingState(0);
  assert.deepEqual(
    reducePairing(idle, { type: 'code-issued', code: 'X', expiresAt: 1 }, 0),
    idle
  );
});

test('expired codes settle to expired and allow a later refresh', () => {
  const now = 10_000;
  const withCode = reducePairing(
    queued(now),
    { type: 'code-issued', code: 'ABCD1234', expiresAt: now + 1000 },
    now
  );
  const expired = settlePairing(withCode, now + 2000);
  assert.equal(expired.status, 'expired');
  assert.equal(expired.code, null);
  const refreshed = reducePairing(expired, { type: 'refresh' }, now + 1000 + MIN_REQUEST_INTERVAL_MS);
  assert.equal(refreshed.status, 'queued');
});

test('failed requests back off exponentially up to the cap', () => {
  const now = 0;
  let state = queued(now);
  state = reducePairing(state, { type: 'request-failed', reason: '429' }, now);
  assert.equal(state.status, 'error');
  assert.equal(state.attempts, 1);
  assert.equal(state.nextRequestAt, retryDelayMs(1));

  state = reducePairing(state, { type: 'refresh' }, state.nextRequestAt);
  const refreshAt = state.nextRequestAt;
  state = reducePairing(state, { type: 'request-failed', reason: '429' }, refreshAt);
  assert.equal(state.nextRequestAt, refreshAt + retryDelayMs(2));
  assert.ok(retryDelayMs(2) > retryDelayMs(1));
  assert.equal(retryDelayMs(50), MAX_RETRY_MS);
});

test('refresh respects the cooldown', () => {
  const now = 10_000;
  const withCode = reducePairing(
    queued(now),
    { type: 'code-issued', code: 'ABCD1234', expiresAt: now + 60_000 },
    now
  );
  assert.deepEqual(reducePairing(withCode, { type: 'refresh' }, now + 1), withCode);
  assert.equal(
    reducePairing(withCode, { type: 'refresh' }, now + MIN_REQUEST_INTERVAL_MS).status,
    'queued'
  );
});

test('paired and cancel transitions', () => {
  const now = 10_000;
  const withCode = reducePairing(
    queued(now),
    { type: 'code-issued', code: 'ABCD1234', expiresAt: now + 60_000 },
    now
  );
  const linked = reducePairing(withCode, { type: 'paired' }, now);
  assert.equal(linked.status, 'linked');
  assert.equal(linked.code, null);
  assert.deepEqual(reducePairing(linked, { type: 'cancel' }, now), initialPairingState(now));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideLease, leaseIsValid, nextLease } from '../src/core/session/lease.ts';

const TTL = 45_000;

test('acquires a free lease with fencing token 1', () => {
  const decision = decideLease(null, 'worker-a', 1000);
  assert.deepEqual(decision, { action: 'acquire', fencingToken: 1 });
  const lease = nextLease(null, decision, 'worker-a', 1000, TTL);
  assert.equal(lease?.holder, 'worker-a');
  assert.equal(lease?.expiresAt, 1000 + TTL);
  assert.equal(leaseIsValid(lease, 'worker-a', 1000), true);
});

test('renews the lease for the same holder', () => {
  const first = nextLease(null, decideLease(null, 'worker-a', 0), 'worker-a', 0, TTL);
  const decision = decideLease(first, 'worker-a', 10_000);
  assert.deepEqual(decision, { action: 'renew', fencingToken: 1 });
  const renewed = nextLease(first, decision, 'worker-a', 10_000, TTL);
  assert.equal(renewed?.expiresAt, 10_000 + TTL);
});

test('waits while another holder is active', () => {
  const lease = nextLease(null, decideLease(null, 'worker-a', 0), 'worker-a', 0, TTL);
  assert.deepEqual(decideLease(lease, 'worker-b', 1000), { action: 'wait', until: TTL });
});

test('takes over an expired lease with a higher fencing token', () => {
  const lease = nextLease(null, decideLease(null, 'worker-a', 0), 'worker-a', 0, TTL);
  const decision = decideLease(lease, 'worker-b', TTL + 1);
  assert.deepEqual(decision, { action: 'acquire', fencingToken: 2 });
});

test('an expired lease is no longer valid for the old holder', () => {
  const lease = nextLease(null, decideLease(null, 'worker-a', 0), 'worker-a', 0, TTL);
  assert.equal(leaseIsValid(lease, 'worker-a', TTL + 1), false);
  assert.equal(leaseIsValid(lease, 'worker-b', 10), false);
  assert.equal(leaseIsValid(null, 'worker-a', 10), false);
});

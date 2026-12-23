import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairingBroker, PairingService } from '../src/core/pairing/broker.ts';
import type { PairingTransport } from '../src/core/pairing/broker.ts';
import { MemoryPairingRepository } from '../src/adapters/memory/repositories.ts';
import { FakeClock } from '../src/shared/clock.ts';
import { createLogger } from '../src/shared/logger.ts';

const logger = createLogger('silent');

function setup(transport?: PairingTransport) {
  const repo = new MemoryPairingRepository();
  const clock = new FakeClock(1_000_000);
  const calls: string[] = [];
  const fakeTransport: PairingTransport = transport ?? {
    async requestPairingCode(phone: string) {
      calls.push(phone);
      return { code: `CODE${calls.length}`, expiresAt: clock.now() + 60_000 };
    },
  };
  const broker = new PairingBroker({ repo, transport: fakeTransport, clock, logger });
  const service = new PairingService({ repo, clock });
  return { repo, clock, broker, service, calls };
}

test('broker requests one code, then respects the cooldown', async () => {
  const { broker, service, clock, calls } = setup();
  const started = await service.start('+1 (555) 123-4567');
  assert.equal(started.ok, true);

  await broker.tick();
  const first = await service.current();
  assert.equal(first?.status, 'code');
  assert.equal(first?.code, 'CODE1');
  assert.equal(calls.length, 1);

  await broker.tick();
  assert.equal(calls.length, 1);

  clock.advance(60_000);
  await broker.tick();
  assert.equal(calls.length, 2);
  const second = await service.current();
  assert.equal(second?.code, 'CODE2');
});

test('broker records failures with a retry window', async () => {
  const failing: PairingTransport = {
    async requestPairingCode() {
      throw new Error('429 rate limited');
    },
  };
  const { broker, service, clock } = setup(failing);
  await service.start('15551234567');
  await broker.tick();
  const record = await service.current();
  assert.equal(record?.status, 'error');
  assert.match(record?.lastError ?? '', /429/);
  const retryAt = record?.nextRequestAt ?? 0;
  assert.ok(retryAt > clock.now());

  await broker.tick();
  assert.equal((await service.current())?.attempts, 1);

  clock.set(retryAt);
  await broker.tick();
  assert.equal((await service.current())?.attempts, 2);
});

test('pairing code and linked events update the active row', async () => {
  const { broker, service } = setup();
  await service.start('15551234567');
  await broker.onPairingCode({ code: 'ZXCV9876', expiresAt: 2_000_000 });
  const withCode = await service.current();
  assert.equal(withCode?.code, 'ZXCV9876');
  assert.equal(withCode?.status, 'code');

  await broker.onPaired();
  const linked = await service.current();
  assert.equal(linked?.status, 'linked');
  assert.equal(linked?.code, null);
});

test('service validates numbers, blocks parallel pairings and cancels', async () => {
  const { service } = setup();
  const invalid = await service.start('not a number');
  assert.equal(invalid.ok, false);

  const started = await service.start('15551234567');
  assert.equal(started.ok, true);
  const same = await service.start('+1 555 123 4567');
  assert.equal(same.ok, true);
  const other = await service.start('15559999999');
  assert.equal(other.ok, false);

  assert.equal(await service.cancel(), true);
  assert.equal(await service.current(), null);
});

test('refresh is rejected during the code cooldown', async () => {
  const { service, broker } = setup();
  await service.start('15551234567');
  await broker.tick();
  const refresh = await service.refresh();
  assert.equal(refresh.ok, false);
  if (!refresh.ok) assert.equal(refresh.reason, 'cooldown');
});

test('a second start within 30 seconds is rejected after a finished pairing', async () => {
  const { service, broker, clock } = setup();
  await service.start('15551234567');
  await broker.onPaired();
  const again = await service.start('15559999999');
  assert.equal(again.ok, false);
  if (!again.ok) assert.match(again.reason, /wait/);
  clock.advance(30_000);
  assert.equal((await service.start('15559999999')).ok, true);
});

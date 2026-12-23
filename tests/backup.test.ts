import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { KeyRing } from '../src/core/crypto/envelope.ts';
import { SessionBackupService } from '../src/core/session/backup.ts';
import { MemorySessionBackupRepository } from '../src/adapters/memory/repositories.ts';
import { FakeClock } from '../src/shared/clock.ts';
import type { SessionBackupRecord, SessionBackupRepository } from '../src/ports/repositories.ts';

const keyRing = new KeyRing('k1', [{ id: 'k1', key: randomBytes(32) }]);

test('seals and restores credentials', async () => {
  const repo = new MemorySessionBackupRepository();
  const service = new SessionBackupService({ repo, keyRing, clock: new FakeClock(5000) });
  const credentials = Buffer.from('{"me":{"id":"15551234567@s.whatsapp.net"}}');
  await service.save(credentials);
  const restored = await service.restore();
  assert.deepEqual(restored, credentials);
});

test('rejects empty credentials', async () => {
  const service = new SessionBackupService({
    repo: new MemorySessionBackupRepository(),
    keyRing,
    clock: new FakeClock(0),
  });
  await assert.rejects(() => service.save(Buffer.alloc(0)), /empty/);
});

test('fails closed on tampered ciphertext', async () => {
  const stored: { record: SessionBackupRecord | null } = { record: null };
  const repo: SessionBackupRepository = {
    async save(sealed, keyId, now) {
      stored.record = { id: 'x', keyId, sealed: Uint8Array.from(sealed), createdAt: now };
    },
    async latest() {
      return stored.record;
    },
  };
  const service = new SessionBackupService({ repo, keyRing, clock: new FakeClock(0) });
  await service.save(Buffer.from('credentials'));
  const record = stored.record;
  assert.ok(record);
  const tampered = Uint8Array.from(record.sealed);
  const last = tampered.length - 1;
  tampered[last] = (tampered[last] ?? 0) ^ 0xff;
  stored.record = { ...record, sealed: tampered };
  await assert.rejects(() => service.restore(), /authentication failed/);
});

test('fails with the wrong key ring', async () => {
  const repo = new MemorySessionBackupRepository();
  const clock = new FakeClock(0);
  await new SessionBackupService({ repo, keyRing, clock }).save(Buffer.from('credentials'));
  const otherRing = new KeyRing('k1', [{ id: 'k1', key: randomBytes(32) }]);
  await assert.rejects(
    () => new SessionBackupService({ repo, keyRing: otherRing, clock }).restore(),
    /authentication failed/
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MusicQueue } from '../src/core/music/queue.ts';
import type { Track } from '../src/core/music/queue.ts';

function track(id: string, durationSec = 60): Track {
  return {
    id,
    title: `Song ${id}`,
    url: `https://youtu.be/${id}`,
    durationSec,
    requestedBy: 'user@s.whatsapp.net',
  };
}

const limits = { maxTracks: 3, maxTrackSeconds: 300 };

test('adds tracks and exposes the first one as current', () => {
  const queue = new MusicQueue(limits);
  assert.equal(queue.current(), null);
  assert.deepEqual(queue.add(track('a')), { ok: true, position: 0 });
  assert.equal(queue.current()?.id, 'a');
  assert.equal(queue.size, 1);
});

test('enforces queue limits, duration and duplicates', () => {
  const queue = new MusicQueue(limits);
  assert.equal(queue.add(track('a')).ok, true);
  assert.equal(queue.add(track('b')).ok, true);
  assert.equal(queue.add(track('c')).ok, true);
  assert.deepEqual(queue.add(track('d')), { ok: false, reason: 'queue-full' });

  const other = new MusicQueue(limits);
  assert.deepEqual(other.add(track('long', 301)), { ok: false, reason: 'too-long' });
  assert.equal(other.add(track('ok', 300)).ok, true);
  assert.deepEqual(other.add(track('ok', 30)), { ok: false, reason: 'duplicate' });
});

test('advances through the queue and clears at the end', () => {
  const queue = new MusicQueue(limits);
  queue.add(track('a'));
  queue.add(track('b'));
  assert.equal(queue.advance()?.id, 'b');
  assert.equal(queue.advance(), null);
  assert.equal(queue.size, 0);
});

test('track loop repeats the current track', () => {
  const queue = new MusicQueue(limits);
  queue.add(track('a'));
  queue.add(track('b'));
  queue.setLoop('track');
  assert.equal(queue.advance()?.id, 'a');
  assert.equal(queue.advance()?.id, 'a');
});

test('skip bypasses track loop', () => {
  const queue = new MusicQueue(limits);
  queue.add(track('a'));
  queue.add(track('b'));
  queue.setLoop('track');
  assert.equal(queue.skip()?.id, 'b');
});

test('queue loop wraps around', () => {
  const queue = new MusicQueue(limits);
  queue.add(track('a'));
  queue.add(track('b'));
  queue.setLoop('queue');
  assert.equal(queue.advance()?.id, 'b');
  assert.equal(queue.advance()?.id, 'a');
});

test('removing the current track falls back to the next one', () => {
  const queue = new MusicQueue(limits);
  queue.add(track('a'));
  queue.add(track('b'));
  queue.add(track('c'));
  queue.advance();
  assert.equal(queue.current()?.id, 'b');
  assert.equal(queue.remove('b'), true);
  assert.equal(queue.current()?.id, 'c');
  assert.equal(queue.remove('missing'), false);
});

test('shuffle is deterministic with an injected random source', () => {
  const queue = new MusicQueue({ maxTracks: 10, maxTrackSeconds: 300 });
  for (const id of ['a', 'b', 'c', 'd']) queue.add(track(id));
  queue.shuffle(() => 0);
  assert.deepEqual(queue.list().map((item) => item.id), ['b', 'c', 'd', 'a']);
  assert.equal(queue.current()?.id, 'b');
});

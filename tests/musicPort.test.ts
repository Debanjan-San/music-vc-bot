import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandRegistry } from '../src/commands/registry.ts';
import { MusicQueue } from '../src/features/music/musicQueueManager.ts';
import { FakeClock } from '../src/shared/clock.ts';
import { YouTubeCookieFile } from '../src/features/download/cookieFile.ts';
import {
  getYouTubeCookiePath,
  youTubeCookieArgs,
} from '../src/features/download/youtube.ts';
import {
  MUSIC_LIMITS,
  formatDuration,
  musicQueueManager,
} from '../src/features/music/musicQueueManager.ts';
import type { MusicTrack } from '../src/features/music/musicQueueManager.ts';
import { registerMusicCommands } from '../src/commands/music/index.ts';
import { SimpleSendBuilder, isUserGroupAdmin } from '../src/commands/compat.ts';
import type { MusicClient, MusicRuntime } from '../src/commands/compat.ts';

function track(phone: string, id: string): MusicTrack {
  return {
    id,
    title: `Track ${id}`,
    author: 'YouTube',
    url: `https://youtu.be/${id}`,
    durationSec: 10,
    requestedBy: 'user',
    requestedByPhone: phone,
  };
}

function fakeClient(overrides: Partial<MusicClient> = {}): MusicClient {
  return {
    waClient: { on: () => undefined, off: () => undefined },
    voip: undefined,
    isOpen: true,
    group: {
      metadata: async () => ({ participants: [] }),
      cachedMetadata: async () => ({ participants: [] }),
    },
    send: (jid) => new SimpleSendBuilder(async () => undefined, jid),
    botJid: () => '1555@s.whatsapp.net',
    botLid: () => '999@lid',
    pnToLid: async (jid) => jid.replace('@s.whatsapp.net', '@lid'),
    isVoipMediaAvailable: async () => false,
    ...overrides,
  };
}

test('formatDuration handles minutes, hours and invalid values', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(Number.NaN), '0:00');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
});

test('the ported queue manager enforces per-user and group limits', () => {
  const group = `music-port-${Date.now()}@g.us`;
  for (let i = 0; i < MUSIC_LIMITS.MAX_USER_QUEUED_TRACKS; i += 1) {
    assert.equal(musicQueueManager.enqueue(group, track('111', `a${i}`), false).ok, true);
  }
  const rejected = musicQueueManager.enqueue(group, track('111', 'extra'), false);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.match(rejected.reason, /already have/);

  assert.equal(musicQueueManager.enqueue(group, track('222', 'extra'), false).ok, true);
  assert.equal(musicQueueManager.enqueue(group, track('111', 'privileged'), true).ok, true);
});

test('playlist enqueue respects the group cap', () => {
  const group = `music-playlist-${Date.now()}@g.us`;
  const result = musicQueueManager.enqueuePlaylist(
    group,
    'Test Playlist',
    Array.from({ length: MUSIC_LIMITS.MAX_QUEUE_PER_GROUP + 10 }, (_, index) =>
      track(`user${index}`, `p${index}`)
    )
  );
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.added, MUSIC_LIMITS.MAX_QUEUE_PER_GROUP);
});

test('the send builder delivers text when awaited', async () => {
  const sent: string[] = [];
  const builder = new SimpleSendBuilder(async (jid, text) => {
    sent.push(`${jid}|${text}`);
  }, 'group@g.us');
  await builder.text('hello').reply(null);
  assert.deepEqual(sent, ['group@g.us|hello']);
});

test('group admin detection matches jid or phone number', async () => {
  const client = fakeClient({
    group: {
      metadata: async () => ({ participants: [] }),
      cachedMetadata: async () => ({
        participants: [
          { id: '111:2@s.whatsapp.net', admin: 'admin' },
          { id: '222@lid', phoneNumber: '333@s.whatsapp.net', admin: 'superadmin' },
          { id: '444@s.whatsapp.net', admin: null },
        ],
      }),
    },
  });
  assert.equal(await isUserGroupAdmin(client, 'group@g.us', '111'), true);
  assert.equal(await isUserGroupAdmin(client, 'group@g.us', '333'), true);
  assert.equal(await isUserGroupAdmin(client, 'group@g.us', '444'), false);
  assert.equal(await isUserGroupAdmin(client, 'group@g.us', '555'), false);
  assert.equal(await isUserGroupAdmin(client, 'not-a-group', '111'), false);
});

test('all ported music commands bridge into a registry', () => {
  const registry = new CommandRegistry();
  const runtime: MusicRuntime = { client: fakeClient(), prefix: '.' };
  registerMusicCommands(registry, runtime);
  for (const name of [
    'vcplay',
    'skip',
    'stop',
    'pause',
    'resume',
    'togglepause',
    'queue',
    'nowplaying',
    'volume',
    'loop',
    'stoploop',
    'shuffle',
  ]) {
    assert.ok(registry.find(name), `missing ${name}`);
  }
  assert.equal(registry.find('djplay')?.name, 'vcplay');
  assert.equal(registry.find('np')?.name, 'nowplaying');
});

test('a ported command runs through the bridge', async () => {
  const registry = new CommandRegistry();
  registerMusicCommands(registry, { client: fakeClient(), prefix: '.' });
  const parsed = registry.parse('.', '.volume 80');
  assert.ok(parsed);
  const replies: string[] = [];
  await parsed.command.run({
    chatJid: `bridge-${Date.now()}@g.us`,
    senderJid: '123@s.whatsapp.net',
    senderPhone: '123',
    senderName: '123',
    isGroup: true,
    args: ['80'],
    raw: '80',
    prefix: '.',
    receivedAt: Date.now(),
    queue: new MusicQueue({ maxTracks: 5, maxTrackSeconds: 100 }),
    resolver: { resolve: async () => ({ title: 'x', url: 'y', durationSec: 1 }) },
    player: {
      play: async () => undefined,
      skip: async () => null,
      stop: async () => undefined,
      pause: () => false,
      resume: () => false,
      nowPlaying: () => null,
    },
    reply: async (text) => {
      replies.push(text);
    },
  });
  assert.match(replies[0] ?? '', /80%/);
});

test('the shared cookie becomes a private file and refreshes on TTL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mvc-cookie-'));
  try {
    const clock = new FakeClock(1_000_000);
    let loads = 0;
    let current: string | null =
      '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecret\n';
    const file = new YouTubeCookieFile({
      source: {
        load: async () => {
          loads += 1;
          return current;
        },
      },
      clock,
      dir,
      ttlMs: 1000,
    });

    const path = await file.refresh();
    assert.ok(path);
    assert.equal(loads, 1);
    assert.match(await readFile(path, 'utf8'), /SID/);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(getYouTubeCookiePath(), path);
    assert.deepEqual(youTubeCookieArgs(), ['--cookies', path]);

    await file.refresh();
    assert.equal(loads, 1, 'cached within the TTL');
    clock.advance(1000);
    await file.refresh();
    assert.equal(loads, 2);

    current = null;
    await file.refresh(true);
    assert.equal(file.path, null);
    assert.equal(getYouTubeCookiePath(), null);
    assert.equal(youTubeCookieArgs().length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function pt(phone: string, id: string, pl?: string): MusicTrack {
  return {
    id,
    title: `Track ${id}`,
    author: 'YouTube',
    url: `https://youtu.be/${id}`,
    durationSec: 10,
    requestedBy: 'user',
    requestedByPhone: phone,
    ...(pl ? { playlistId: pl } : {}),
  };
}

function setupGroup(groupJid?: string): { mq: MusicQueue; state: import('../src/features/music/musicQueueManager.ts').GroupMusicState } {
  const mq = new MusicQueue({ maxTracks: 50, maxTrackSeconds: 600 });
  const gid = groupJid || `test-${Date.now()}@g.us`;
  const state = mq.getOrCreate(gid);
  return { mq, state };
}

test('enqueuePlaylist creates playlist and tags tracks with playlistId', () => {
  const { mq, state } = setupGroup();
  const tracks = [
    pt('111', 'p1'),
    pt('111', 'p2'),
    pt('111', 'p3'),
  ];
  const result = mq.enqueuePlaylist('test-group', 'My Playlist', tracks);
  if (!result.ok) return;
  const playlistId = result.playlistId;
  assert.equal(result.added, 3);
  assert.equal(typeof playlistId, 'string');
  assert.equal(playlistId.length > 0, true);

  const stateAfter = mq.get('test-group')!;
  assert.equal(stateAfter.queue.length, 3);
  for (const t of stateAfter.queue) {
    assert.equal(t.playlistId, playlistId);
  }

  const pl = mq.getPlaylist('test-group', playlistId);
  assert.ok(pl);
  assert.equal(pl!.name, 'My Playlist');
  assert.equal(pl!.trackIds.length, 3);
  assert.equal(pl!.loopMode, 'off');
});

test('setPlaylistLoop changes loop mode', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const res = mq.enqueuePlaylist('test-group', 'Test PL', tracks);
  if (!res.ok) return;
  const playlistId = res.playlistId;

  assert.equal(mq.setPlaylistLoop('test-group', playlistId, 'track'), 'track');
  assert.equal(mq.setPlaylistLoop('test-group', playlistId, 'playlist'), 'playlist');
  assert.equal(mq.setPlaylistLoop('test-group', playlistId, 'off'), 'off');

  // Invalid playlist returns null
  assert.equal(mq.setPlaylistLoop('test-group', 'nonexistent', 'track'), null);
});

test('getPlaylist returns playlist info', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const res = mq.enqueuePlaylist('test-group', 'My List', tracks);
  if (!res.ok) return;
  const playlistId = res.playlistId;

  const pl = mq.getPlaylist('test-group', playlistId);
  assert.ok(pl);
  assert.equal(pl!.id, playlistId);
  assert.equal(pl!.name, 'My List');
  assert.equal(pl!.trackIds.length, 2);
  assert.equal(pl!.loopMode, 'off');

  const missing = mq.getPlaylist('test-group', 'nope');
  assert.equal(missing, null);
});

test('getPlaylistForTrack finds playlist for a track', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const res = mq.enqueuePlaylist('test-group', 'Test PL', tracks);
  if (!res.ok) return;
  const playlistId = res.playlistId;

  const state = mq.get('test-group')!;
  const firstTrack = state.queue[0]!;
  const pl = mq.getPlaylistForTrack('test-group', firstTrack.id);
  assert.ok(pl);
  assert.equal(pl!.id, playlistId);

  const noPl = mq.getPlaylistForTrack('test-group', 'nonexistent-track');
  assert.equal(noPl, null);
});

test('shuffle within playlist reorders only playlist tracks', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2'), pt('111', 'p3')];
  // Add playlist tracks
  const plRes = mq.enqueuePlaylist('test-group', 'Shuffle PL', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;
  // Add a non-playlist track
  mq.enqueue('test-group', pt('111', 'x1'), true);

  const stateBefore = mq.get('test-group')!;
  const playlistTrackIndices = stateBefore.queue
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.playlistId === playlistId)
    .map(({ i }) => i);

  // Shuffle with deterministic random (always returns 0, so j=0 always)
  mq.shuffle('test-group', playlistId, () => 0);

  const stateAfter = mq.get('test-group')!;
  // The non-playlist track should stay in place
  const nonPlaylistTrack = stateAfter.queue.find((t) => !t.playlistId);
  assert.ok(nonPlaylistTrack);
  assert.equal(nonPlaylistTrack.id, 'x1');

  // Playlist track IDs should still be the same set
  const afterPlaylistIds = stateAfter.queue
    .filter((t) => t.playlistId === playlistId)
    .map((t) => t.id)
    .sort();
  const beforePlaylistIds = tracks.map((t) => t.id).sort();
  assert.deepEqual(afterPlaylistIds, beforePlaylistIds);
});

test('advance with playlist loop=track repeats current track', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const plRes = mq.enqueuePlaylist('test-group', 'Loop PL', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;

  mq.setPlaylistLoop('test-group', playlistId, 'track');

  const s = mq.get('test-group')!;
  // First advance: returns first track
  const first = mq.advance(s);
  assert.ok(first);
  assert.equal(first.id, 'p1');

  // Second advance with track loop: returns same track again
  const second = mq.advance(s);
  assert.ok(second);
  assert.equal(second.id, 'p1');

  // Third advance: still same track
  const third = mq.advance(s);
  assert.ok(third);
  assert.equal(third.id, 'p1');
});

test('advance with playlist loop=playlist wraps to first playlist track', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2'), pt('111', 'p3')];
  const plRes = mq.enqueuePlaylist('test-group', 'Loop PL', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;

  mq.setPlaylistLoop('test-group', playlistId, 'playlist');

  const s = mq.get('test-group')!;
  // Play through all three tracks
  const t1 = mq.advance(s);
  assert.ok(t1);
  assert.equal(t1.id, 'p1');

  const t2 = mq.advance(s);
  assert.ok(t2);
  assert.equal(t2.id, 'p2');

  const t3 = mq.advance(s);
  assert.ok(t3);
  assert.equal(t3.id, 'p3');

  // Fourth advance wraps back to p1
  const t4 = mq.advance(s);
  assert.ok(t4);
  assert.equal(t4.id, 'p1');
});

test('advance with playlist loop=off moves to next track in queue', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const plRes = mq.enqueuePlaylist('test-group', 'Loop PL', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;

  // playlist loop stays 'off' by default
  const s = mq.get('test-group')!;

  const t1 = mq.advance(s);
  assert.ok(t1);
  assert.equal(t1.id, 'p1');

  const t2 = mq.advance(s);
  assert.ok(t2);
  assert.equal(t2.id, 'p2');

  // Third advance: end of playlist tracks, loop='off' so returns null
  const t3 = mq.advance(s);
  assert.equal(t3, null);
});

test('advance interleaves non-playlist tracks after playlist tracks', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const plRes = mq.enqueuePlaylist('test-group', 'Interleave PL', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;

  // Add a non-playlist track after the playlist tracks
  mq.enqueue('test-group', pt('111', 'x1'), true);

  const s = mq.get('test-group')!;
  const t1 = mq.advance(s);
  assert.ok(t1);
  assert.equal(t1.id, 'p1');

  const t2 = mq.advance(s);
  assert.ok(t2);
  assert.equal(t2.id, 'p2');

  const t3 = mq.advance(s);
  assert.ok(t3);
  assert.equal(t3.id, 'x1');

  const t4 = mq.advance(s);
  assert.equal(t4, null);
});

test('currentPlaylistId is set correctly after advance', () => {
  const { mq } = setupGroup();
  const tracks = [pt('111', 'p1'), pt('111', 'p2')];
  const plRes = mq.enqueuePlaylist('test-group', 'CPL Test', tracks);
  if (!plRes.ok) return;
  const playlistId = plRes.playlistId;

  const s = mq.get('test-group')!;

  // Before any advance, currentPlaylistId should be null
  assert.equal(s.currentPlaylistId, null);

  const t1 = mq.advance(s);
  assert.ok(t1);
  assert.equal(s.currentPlaylistId, playlistId);

  const t2 = mq.advance(s);
  assert.ok(t2);
  assert.equal(s.currentPlaylistId, playlistId);

  const t3 = mq.advance(s);
  assert.equal(t3, null);
  assert.equal(s.currentPlaylistId, null);
});

import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';

export type LoopMode = 'off' | 'track' | 'queue';
export type PlaybackMode = 'voip' | 'chat';
export type PlaylistLoopMode = 'off' | 'track' | 'playlist';

export interface MusicTrack {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly url: string;
  readonly durationSec: number;
  readonly requestedBy: string;
  readonly requestedByPhone: string;
  readonly thumbnailUrl?: string;
  /** Which playlist this track belongs to (undefined for standalone tracks). */
  readonly playlistId?: string;
  /** Playback source. Radio tracks carry a raw stream URL and no duration. */
  readonly source?: 'youtube' | 'radio';
  /** Also send this track as video into the call (YouTube tracks only). */
  readonly video?: boolean;
}

export interface PlaylistInfo {
  readonly id: string;
  readonly name: string;
  readonly trackIds: readonly string[];
  readonly loopMode: PlaylistLoopMode;
}

export interface GroupMusicState {
  readonly groupJid: string;
  readonly queue: MusicTrack[];
  current: MusicTrack | null;
  startedAtMs: number;
  isPlaying: boolean;
  isPaused: boolean;
  volume: number; // 10..200 (%)
  loopMode: LoopMode;
  djOnly: boolean;
  mode: PlaybackMode;
  callId: string | null;
  readonly callIds: Map<string, string>;
  isGroupCall: boolean;
  callActive: boolean;
  groupCallBlockedUntil: number;
  /** A voice chat already exists in the group: wait for a ring instead of starting one. */
  joinRequired: boolean;
  prefetched: { trackId: string; promise: Promise<{ filePath: string }> } | null;
  cachedAudio: { trackId: string; filePath: string } | null;
  ffmpegProc: ChildProcess | null;
  videoProc: ChildProcess | null;
  skipRequested: boolean;
  stopRequested: boolean;
  readonly skipVotes: Set<string>;
  idleTimer: NodeJS.Timeout | null;
  lastActivityAt: number;
  /** Playlists belonging to this group. */
  readonly playlists: Map<string, PlaylistInfo>;
  /** Currently active playlist (null when no playlist track is current). */
  currentPlaylistId: string | null;
}

export const MUSIC_LIMITS = {
  MAX_QUEUE_PER_GROUP: 50,
  MAX_USER_QUEUED_TRACKS: 5,
  MAX_ACTIVE_GROUPS: 25,
  VOTE_SKIP_THRESHOLD: 3,
  IDLE_LEAVE_MS: 2 * 60_000,
} as const;

export type QueueLimits = {
  maxTracks: number;
  maxTrackSeconds: number;
};

export type Track = MusicTrack;

function makeTrackId(): string {
  return `tr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makePlaylistId(): string {
  return `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

class MusicQueueManager {
  private readonly groups = new Map<string, GroupMusicState>();
  readonly #limits: QueueLimits;

  constructor(limits: QueueLimits) {
    this.#limits = limits;
  }

  get limits(): QueueLimits {
    return this.#limits;
  }

  get(groupJid: string): GroupMusicState | undefined {
    return this.groups.get(groupJid);
  }

  findByCallId(callId: string): GroupMusicState | undefined {
    if (!callId) return undefined;
    for (const state of this.groups.values()) {
      if (state.callId === callId || state.callIds.has(callId)) return state;
    }
    return undefined;
  }

  togglePause(
    groupJid: string
  ): { ok: true; isPaused: boolean; title: string } | { ok: false; reason: string } {
    const state = this.groups.get(groupJid);
    if (!state || !state.isPlaying || !state.current) {
      return { ok: false, reason: 'Nothing is playing right now.' };
    }
    state.isPaused = !state.isPaused;
    state.lastActivityAt = Date.now();
    return { ok: true, isPaused: state.isPaused, title: state.current.title };
  }

  setLoopMode(groupJid: string, mode: LoopMode): LoopMode {
    const state = this.getOrCreate(groupJid);
    state.loopMode = mode;
    state.lastActivityAt = Date.now();
    return state.loopMode;
  }

  /**
   * Set the loop mode for a specific playlist in a group.
   * 'track' = repeat the current track of that playlist only.
   * 'playlist' = repeat the entire playlist from the beginning when it ends.
   * 'off' = play through once and stop.
   */
  setPlaylistLoop(
    groupJid: string,
    playlistId: string,
    mode: PlaylistLoopMode
  ): PlaylistLoopMode | null {
    const state = this.groups.get(groupJid);
    if (!state) return null;
    const pl = state.playlists.get(playlistId);
    if (!pl) return null;
    state.playlists.set(playlistId, { ...pl, loopMode: mode });
    state.lastActivityAt = Date.now();
    return mode;
  }

  getPlaylist(groupJid: string, playlistId: string): PlaylistInfo | null {
    const state = this.groups.get(groupJid);
    if (!state) return null;
    return state.playlists.get(playlistId) ?? null;
  }

  getPlaylistForTrack(groupJid: string, trackId: string): PlaylistInfo | null {
    const state = this.groups.get(groupJid);
    if (!state) return null;
    for (const pl of state.playlists.values()) {
      if (pl.trackIds.includes(trackId)) return pl;
    }
    return null;
  }

  /**
   * Shuffle tracks within a specific playlist, or the whole queue if no playlistId given.
   * Reorders tracks in-place in state.queue.
   */
  shuffle(
    groupJid: string,
    playlistId?: string,
    random: () => number = Math.random
  ): boolean {
    const state = this.groups.get(groupJid);
    if (!state) return false;

    if (playlistId) {
      const pl = state.playlists.get(playlistId);
      if (!pl) return false;
      // Find indices of tracks belonging to this playlist
      const indices = state.queue
        .map((t, i) => ({ t, i }))
        .filter(({ t }) => t.playlistId === playlistId)
        .map(({ i }) => i);
      // Fisher-Yates on those indices
      for (let i = indices.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const idxI = indices[i]!;
        const idxJ = indices[j]!;
        [state.queue[idxI]!, state.queue[idxJ]!] = [state.queue[idxJ]!, state.queue[idxI]!];
      }
    } else {
      // Fisher-Yates on the whole queue
      for (let i = state.queue.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [state.queue[i]!, state.queue[j]!] = [state.queue[j]!, state.queue[i]!];
      }
      // Reset current index since order changed
      state.current = state.queue.length > 0 ? state.queue[0]! : null;
    }
    state.lastActivityAt = Date.now();
    return true;
  }

  getOrCreate(groupJid: string): GroupMusicState {
    const existing = this.groups.get(groupJid);
    if (existing) {
      existing.lastActivityAt = Date.now();
      return existing;
    }

    // Evict oldest idle stopped group if at capacity
    if (this.groups.size >= MUSIC_LIMITS.MAX_ACTIVE_GROUPS) {
      let oldestIdleKey: string | null = null;
      let oldestTs = Infinity;
      for (const [key, st] of this.groups) {
        if (!st.isPlaying && !st.callId && st.lastActivityAt < oldestTs) {
          oldestTs = st.lastActivityAt;
          oldestIdleKey = key;
        }
      }
      if (oldestIdleKey) this.groups.delete(oldestIdleKey);
    }

    const state: GroupMusicState = {
      groupJid,
      queue: [],
      current: null,
      startedAtMs: 0,
      isPlaying: false,
      isPaused: false,
      volume: 100,
      loopMode: 'off',
      djOnly: false,
      mode: 'chat',
      callId: null,
      callIds: new Map<string, string>(),
      isGroupCall: false,
      callActive: false,
      groupCallBlockedUntil: 0,
      joinRequired: false,
      prefetched: null,
      cachedAudio: null,
      ffmpegProc: null,
      videoProc: null,
      skipRequested: false,
      stopRequested: false,
      skipVotes: new Set<string>(),
      idleTimer: null,
      lastActivityAt: Date.now(),
      playlists: new Map(),
      currentPlaylistId: null,
    };
    this.groups.set(groupJid, state);
    return state;
  }

  clearIdleTimer(state: GroupMusicState): void {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
  }

  enqueue(
    groupJid: string,
    track: MusicTrack,
    isPrivileged: boolean
  ): { ok: true; position: number } | { ok: false; reason: string } {
    const state = this.getOrCreate(groupJid);
    if (state.queue.length >= MUSIC_LIMITS.MAX_QUEUE_PER_GROUP) {
      return {
        ok: false,
        reason: `Queue is full (${MUSIC_LIMITS.MAX_QUEUE_PER_GROUP} tracks max per group).`,
      };
    }
    if (!isPrivileged) {
      const userCount = state.queue.filter(
        (t) => t.requestedByPhone === track.requestedByPhone
      ).length;
      if (userCount >= MUSIC_LIMITS.MAX_USER_QUEUED_TRACKS) {
        return {
          ok: false,
          reason: `You already have ${MUSIC_LIMITS.MAX_USER_QUEUED_TRACKS} tracks queued. Wait for them to play or ask an admin.`,
        };
      }
    }
    const trackWithId: MusicTrack = { ...track, id: track.id || makeTrackId() };
    state.queue.push(trackWithId);
    state.lastActivityAt = Date.now();
    return { ok: true, position: state.queue.length };
  }

  /**
   * Queues a playlist in one go: the per-user track limit does not apply, the
   * group queue cap does. Creates a playlist entry so tracks can be looped
   * and shuffled independently. Returns how many tracks were added and the
   * playlist id.
   */
  enqueuePlaylist(
    groupJid: string,
    name: string,
    tracks: readonly MusicTrack[]
  ):
    | { ok: true; added: number; position: number; playlistId: string }
    | { ok: false; reason: string } {
    const state = this.getOrCreate(groupJid);
    const free = MUSIC_LIMITS.MAX_QUEUE_PER_GROUP - state.queue.length;
    if (free <= 0) {
      return {
        ok: false,
        reason: `Queue is full (${MUSIC_LIMITS.MAX_QUEUE_PER_GROUP} tracks max per group).`,
      };
    }
    const slice = tracks.slice(0, free);
    const playlistId = makePlaylistId();
    const trackIds = slice.map((t) => t.id || makeTrackId());

    const tracksWithPlaylist: MusicTrack[] = slice.map((t, i) => ({
      ...t,
      id: t.id || makeTrackId(),
      playlistId,
    }));

    state.playlists.set(playlistId, {
      id: playlistId,
      name,
      trackIds,
      loopMode: 'off',
    });

    state.queue.push(...tracksWithPlaylist);
    state.lastActivityAt = Date.now();
    return { ok: true, added: slice.length, position: state.queue.length, playlistId };
  }

  /**
   * Advance to the next track, respecting playlist loop modes.
   * Returns the next track to play, or null if the queue is exhausted.
   * Callers should handle loop='queue' wrapping themselves if desired.
   */
  advance(state: GroupMusicState, opts?: { skipped?: boolean; replayCurrent?: boolean }): MusicTrack | null {
    const skipped = opts?.skipped === true;
    if (state.queue.length === 0) return null;
    const current = state.current;
    if (!current) {
      // No current track yet: play the first track in queue
      const first = state.queue[0]!;
      state.current = first;
      state.currentPlaylistId = first.playlistId ?? null;
      return first;
    }

    // Determine the current track's index in the queue
    const currentIndex = state.queue.findIndex((t) => t.id === current.id);
    if (currentIndex < 0) {
      // Current track not in queue (shouldn't happen): play first
      const first = state.queue[0]!;
      state.current = first;
      state.currentPlaylistId = first.playlistId ?? null;
      return first;
    }

    // Restarted loop (ring arrived after wait-for-ring): replay the waited track.
    if (opts?.replayCurrent && !skipped) {
      state.lastActivityAt = Date.now();
      return current;
    }

    const currentPlaylistId = current.playlistId ?? null;

    // If current track belongs to a playlist with loop='track', repeat it
    if (currentPlaylistId && !skipped) {
      const pl = state.playlists.get(currentPlaylistId);
      if (pl && pl.loopMode === 'track') {
        state.lastActivityAt = Date.now();
        return current;
      }
      // If playlist loop='playlist', find the next track with the same playlistId
      if (pl && pl.loopMode === 'playlist') {
        const nextIdx = state.queue
          .slice(currentIndex + 1)
          .findIndex((t) => t.playlistId === currentPlaylistId);
        if (nextIdx >= 0) {
          const absIdx = currentIndex + 1 + nextIdx;
          const nextTrack = state.queue[absIdx]!;
          state.current = nextTrack;
          state.currentPlaylistId = currentPlaylistId;
          state.lastActivityAt = Date.now();
          return nextTrack;
        }
        // Wrap around to the first track of this playlist
        const firstIdx = state.queue.findIndex((t) => t.playlistId === currentPlaylistId);
        if (firstIdx >= 0) {
          const firstTrack = state.queue[firstIdx]!;
          state.current = firstTrack;
          state.currentPlaylistId = currentPlaylistId;
          state.lastActivityAt = Date.now();
          return firstTrack;
        }
      }
    }

    // Global loop='track' repeats the current item (song or station).
    if (state.loopMode === 'track' && !skipped) {
      state.lastActivityAt = Date.now();
      return current;
    }

    // Regular advance: move to the next track in the queue
    const nextIndex = currentIndex + 1;
    if (nextIndex < state.queue.length) {
      const next = state.queue[nextIndex]!;
      state.current = next;
      state.currentPlaylistId = next.playlistId ?? null;
      state.lastActivityAt = Date.now();
      return next;
    }

    // End of queue reached
    if (state.loopMode === 'queue') {
      // Wrap around to the beginning of the queue
      const first = state.queue[0]!;
      state.current = first;
      state.currentPlaylistId = first.playlistId ?? null;
      state.lastActivityAt = Date.now();
      return first;
    }
    state.current = null;
    state.currentPlaylistId = null;
    return null;
  }

  resetPlayback(state: GroupMusicState): void {
    this.clearIdleTimer(state);
    state.queue.length = 0;
    state.current = null;
    state.startedAtMs = 0;
    state.isPlaying = false;
    state.isPaused = false;
    state.callActive = false;
    state.skipRequested = false;
    state.stopRequested = false;
    state.skipVotes.clear();
    if (state.ffmpegProc && !state.ffmpegProc.killed) {
      state.ffmpegProc.kill('SIGKILL');
    }
    state.ffmpegProc = null;
    if (state.videoProc && !state.videoProc.killed) {
      state.videoProc.kill('SIGKILL');
    }
    state.videoProc = null;

    if (state.cachedAudio) {
      const fp = state.cachedAudio.filePath;
      state.cachedAudio = null;
      void fs.promises.unlink(fp).catch(() => {});
    }
    if (state.prefetched) {
      const pending = state.prefetched.promise;
      state.prefetched = null;
      void pending.then((r) => fs.promises.unlink(r.filePath).catch(() => {})).catch(() => {});
    }
  }
}

export const musicQueueManager = new MusicQueueManager({
  maxTracks: 50,
  maxTrackSeconds: 600,
});
export { MusicQueueManager as MusicQueue };

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const s = Math.floor(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

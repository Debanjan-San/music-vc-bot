import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { CallState } from '@zapo-js/voip';
import type { ZapoClientAdapter } from '../../commands/compat.ts';
import { ffmpegPath } from '../../shared/ffmpeg.ts';

import {
  getYouTubeInfo,
  listYoutubePlaylist,
  searchYoutube,
  youtubeAudioDl,
  youtubeDl,
} from '../download/youtube.ts';
import { AnnexBSplitter, ffmpegVideoArgs } from './videoFeed.ts';
import { currentVideoProfile, widthForHeight, type VideoProfile } from './videoLimits.ts';
import { CAPABILITY_VIDEO_OFFER, createCallLink, parseCallLink } from './callLink.ts';
import { parseRelayFromAck } from '../../../node_modules/@zapo-js/voip/dist/relay/relay-ack.js';
import { readGroupCallRoster } from '../../../node_modules/@zapo-js/voip/dist/signaling/group-info.js';
import {
  formatDuration,
  MUSIC_LIMITS,
  musicQueueManager,
  type GroupMusicState,
  type MusicTrack,
} from './musicQueueManager.ts';
import type { RadioStation } from '../radio/stations.ts';

const VOIP_SAMPLE_RATE = 16_000;
const VOIP_CHUNK_SAMPLES = 320; // 20ms @ 16kHz
const VOIP_CHUNK_BYTES = VOIP_CHUNK_SAMPLES * 4; // Float32LE

const activeCallWatchers = new WeakSet<object>();

/** Voice-chat invites seen per group, so a later :vcplay can join them. */
const pendingGroupCalls = new Map<string, { callId: string; at: number }>();
const PENDING_CALL_TTL_MS = 10 * 60_000;

function rememberPendingCall(groupJid: string, callId: string): void {
  pendingGroupCalls.set(groupJid, { callId, at: Date.now() });
  for (const [group, entry] of pendingGroupCalls) {
    if (Date.now() - entry.at > PENDING_CALL_TTL_MS) pendingGroupCalls.delete(group);
  }
}

function takePendingCall(groupJid: string): string | null {
  const entry = pendingGroupCalls.get(groupJid);
  if (!entry) return null;
  if (Date.now() - entry.at > PENDING_CALL_TTL_MS) {
    pendingGroupCalls.delete(groupJid);
    return null;
  }
  return entry.callId;
}

function forgetPendingCall(groupJid: string, callId: string): void {
  if (pendingGroupCalls.get(groupJid)?.callId === callId) pendingGroupCalls.delete(groupJid);
}

/**
 * Groups where :vcplay is waiting for the bot to join a voice chat. A ring is
 * only accepted while one of these is set, so ringing the bot for fun does
 * nothing. TTL matches the pending-call memory.
 */
const awaitingJoinGroups = new Map<string, number>();

function markAwaitingJoin(groupJid: string): void {
  awaitingJoinGroups.set(groupJid, Date.now());
  for (const [group, at] of awaitingJoinGroups) {
    if (Date.now() - at > PENDING_CALL_TTL_MS) awaitingJoinGroups.delete(group);
  }
}

function clearAwaitingJoin(groupJid: string): void {
  awaitingJoinGroups.delete(groupJid);
}

function isAwaitingJoin(groupJid: string): boolean {
  const at = awaitingJoinGroups.get(groupJid);
  if (!at) return false;
  if (Date.now() - at > PENDING_CALL_TTL_MS) {
    awaitingJoinGroups.delete(groupJid);
    return false;
  }
  return true;
}

/** Leave any call legs left over from a previous run so they don't count
 * against the concurrent-call limit on this fresh process. */
async function cleanupStaleCalls(client: ZapoClientAdapter): Promise<void> {
  const voip = client.voip;
  if (!voip) return;
  for (const c of voip.getCalls()) {
    try {
      if (c.stateData?.state !== CallState.Ended) {
        await voip.leaveCall(c.callId).catch(() => undefined);
        console.log(`[music] left stale call ${c.callId} in ${c.groupJid ?? '-'}`);
      }
    } catch {
      // ignore
    }
  }
}

function ensureCallListeners(client: ZapoClientAdapter): void {
  const wa = client.waClient;
  if (!wa || activeCallWatchers.has(wa)) return;
  activeCallWatchers.add(wa);
  void cleanupStaleCalls(client);

  wa.on('voip_call_state' as never, ((call: { callId?: string; groupJid?: string; stateData?: { state?: string; endReason?: string } }) => {
    console.log(
      `[music] voip state ${call?.callId ?? '-'} state=${call?.stateData?.state ?? '-'} reason=${call?.stateData?.endReason ?? '-'} group=${call?.groupJid ?? '-'}`
    );
  }) as never);

  wa.on('voip_call_error' as never, ((err: unknown) => {
    console.warn(`[music] voip error: ${err instanceof Error ? err.message : String(err)}`);
  }) as never);

  // Join a group call somebody else started (the "Join" button equivalent):
  // accept it and register it, so the running audio pump streams into it.
  // Any incoming group call is accepted immediately - the user doesn't need
  // to run :vcplay first.
  wa.on('voip_call_incoming' as never, ((call: { callId?: string; groupJid?: string; isGroupCall?: boolean; joinable?: boolean; stateData?: { state?: string } }) => {
    console.log(
      `[music] incoming call ${call?.callId ?? '-'} group=${call?.groupJid ?? '-'} isGroupCall=${call?.isGroupCall ?? '-'} joinable=${call?.joinable ?? '-'} state=${call?.stateData?.state ?? '-'}`
    );
    if (!call?.callId) return;
    const groupJid = call.groupJid;
    if (!groupJid) return;
    const voip = client.voip;
    if (!voip) return;
    const state = musicQueueManager.getOrCreate(groupJid);
    if (state.callIds.has(call.callId)) return;
    rememberPendingCall(groupJid, call.callId);
    // Accept right away: the offer carries the relay data a join needs, and
    // once it rings out that data is gone from a fresh process. Accepting now
    // works in any group size - joining needs no roster.
    void (async () => {
      try {
        await voip.acceptCall(call.callId!);
        forgetPendingCall(groupJid, call.callId!);
        state.callIds.set(call.callId!, 'group');
        state.callId = call.callId!;
        state.isGroupCall = true;
        state.joinRequired = false;
        console.log(`[music] auto-joined incoming group call ${call.callId} in ${groupJid}`);
        if (state.queue.length > 0 && !state.isPlaying) {
          state.stopRequested = false;
          void runGroupLoop(client, state);
        }
      } catch (err: unknown) {
        console.warn(
          `[music] could not join incoming group call ${call.callId}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })();
  }) as never);

  wa.on('voip_call_ended' as never, ((ev: { callId?: string; joinable?: boolean; isGroupCall?: boolean; groupJid?: string }) => {
    if (!ev?.callId) return;
    const state = musicQueueManager.findByCallId(ev.callId);
    if (!state) return;

    state.callIds.delete(ev.callId);
    if (state.callId === ev.callId) {
      const nextCid = state.callIds.keys().next().value;
      state.callId = nextCid ?? null;
    }

    if (state.callIds.size > 0) return;

    const wasActive = state.callActive;
    state.callId = null;
    state.callActive = false;
    musicQueueManager.clearIdleTimer(state);
    if (state.ffmpegProc && !state.ffmpegProc.killed) {
      state.ffmpegProc.kill('SIGKILL');
      state.ffmpegProc = null;
    }
    if (state.videoProc && !state.videoProc.killed) {
      state.videoProc.kill('SIGKILL');
      state.videoProc = null;
    }
    if (wasActive && state.isPlaying && !state.stopRequested) {
      state.stopRequested = true;
      void client
        .send(state.groupJid)
        .text('📞 Voice call ended. Music playback stopped.')
        .then(undefined, () => null);
    }
  }) as never);
}

/** Tracks longer than this are never played. */
const MAX_TRACK_SECONDS = 7 * 60;

function isPlaylistUrl(query: string): boolean {
  return /^https?:\/\//i.test(query.trim()) && /[?&]list=|\/playlist\b/i.test(query);
}

function makeTrack(params: {
  url: string;
  title: string;
  author?: string;
  durationSec?: number;
  requestedBy: string;
  requestedByPhone: string;
  video?: boolean;
}): MusicTrack {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: params.title,
    author: params.author || 'YouTube',
    url: params.url,
    durationSec: params.durationSec || 0,
    requestedBy: params.requestedBy,
    requestedByPhone: params.requestedByPhone,
    ...(params.video ? { video: true } : {}),
  };
}

async function resolveTrack(
  query: string,
  requestedBy: string,
  requestedByPhone: string,
  video = false
): Promise<MusicTrack> {
  const isUrl = /^https?:\/\//i.test(query.trim());
  const url = isUrl ? query.trim() : await searchYoutube(query);
  const info = await getYouTubeInfo(url).catch(() => null);
  const durationSec = info?.durationSec || 0;
  if (video) {
    const profile = currentVideoProfile();
    if (!profile.allowVideo) {
      throw new Error('video streaming is disabled on this server - use vcplay for audio');
    }
    if (durationSec > profile.maxDurationSec) {
      throw new Error(
        `it is ${formatDuration(durationSec)} long, and on this server video is limited to ${formatDuration(profile.maxDurationSec)} (${profile.label})`
      );
    }
  } else if (durationSec > MAX_TRACK_SECONDS) {
    throw new Error(
      `it is ${formatDuration(durationSec)} long, and only tracks under 7 minutes are played`
    );
  }
  return makeTrack({
    url,
    title: info?.title || query,
    ...(info?.author ? { author: info.author } : {}),
    durationSec,
    requestedBy,
    requestedByPhone,
    ...(video ? { video: true } : {}),
  });
}

/** Expands a playlist URL into playable tracks, dropping anything 7 minutes or longer. */
async function resolvePlaylistTracks(
  url: string,
  requestedBy: string,
  requestedByPhone: string,
  video = false
): Promise<{ tracks: MusicTrack[] } | { error: string }> {
  try {
    const entries = await listYoutubePlaylist(url);
    const profile = video ? currentVideoProfile() : null;
    const limit = video && profile ? profile.maxDurationSec : MAX_TRACK_SECONDS;
    const tracks = entries
      .filter((entry) => !entry.durationSec || entry.durationSec <= limit)
      .map((entry) =>
        makeTrack({
          url: `https://www.youtube.com/watch?v=${entry.id}`,
          title: entry.title,
          durationSec: entry.durationSec,
          requestedBy,
          requestedByPhone,
          ...(video ? { video: true } : {}),
        })
      );
    if (tracks.length === 0) {
      return {
        error: video
          ? `No videos within this server's video limit (${profile ? formatDuration(profile.maxDurationSec) : 'unknown'}) were found in that playlist.`
          : 'No tracks under 7 minutes were found in that playlist.',
      };
    }
    return { tracks };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: `Could not read that playlist: ${message}` };
  }
}

/** resolveTrack with a user-facing error instead of a thrown exception. */
async function tryResolveTrack(
  query: string,
  requestedBy: string,
  requestedByPhone: string,
  video = false
): Promise<{ track: MusicTrack } | { error: string }> {
  try {
    return { track: await resolveTrack(query, requestedBy, requestedByPhone, video) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: `Could not find "${query}": ${message}. Try another song name or a YouTube link.` };
  }
}

async function waitForCallReady(
  client: ZapoClientAdapter,
  voip: NonNullable<ZapoClientAdapter['voip']>,
  callId: string,
  timeoutMs = 4_000
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      client.waClient.off('voip_call_state' as never, onState as never);
      const cur = voip.getCall(callId);
      const state = cur?.stateData?.state ?? cur?.state;
      resolve(!cur || state === CallState.Ended);
    }, timeoutMs);
    const onState = (ev: {
      callId?: string;
      state?: string;
      stateData?: { state?: string };
    }) => {
      if (ev.callId !== callId) return;
      const state = ev.stateData?.state ?? ev.state;
      if (state === CallState.Active) {
        clearTimeout(timer);
        client.waClient.off('voip_call_state' as never, onState as never);
        resolve(false);
      } else if (state === CallState.Ended) {
        clearTimeout(timer);
        client.waClient.off('voip_call_state' as never, onState as never);
        resolve(true);
      }
    };
    client.waClient.on('voip_call_state' as never, onState as never);
  });
}

const GROUP_CALL_BLOCK_TTL_MS = 10 * 60_000;
/** A group offer can be nacked (412 = roster mismatch) seconds after it is sent. */
const GROUP_CALL_READY_TIMEOUT_MS = 15_000;
const GROUP_CALL_ATTEMPTS = 2;
/** How long to wait for the socket to come back before another call attempt. */
const SOCKET_WAIT_TIMEOUT_MS = 25_000;
/**
 * The server validates `<group_info>` against the whole group roster: a
 * partial list is nacked 412. The engine caps group calls at 64 members,
 * ourselves included.
 */
const GROUP_CALL_MAX_TARGETS = 63;
/** Largest group in which a ringing group call can be started (server cap). */
const GROUP_CALL_MAX_START_SIZE = 23;
/**
 * Above this group size the bot does not start a voice chat itself: the user
 * starts one and rings the bot, which then joins and plays the music.
 */
const VOICE_CHAT_SELF_START_MAX = 10;

function waitForSocket(client: ZapoClientAdapter, timeoutMs: number): Promise<boolean> {
  if (client.isOpen) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const finish = (value: boolean) => {
      clearTimeout(timer);
      client.waClient.off('connection' as never, onChange as never);
      resolve(value);
    };
    const onChange = (event: { status?: string }) => {
      if (event?.status === 'open') finish(true);
    };
    const timer = setTimeout(() => finish(client.isOpen), timeoutMs);
    client.waClient.on('connection' as never, onChange as never);
  });
}

async function resolveCallTargets(
  client: ZapoClientAdapter,
  groupJid: string,
  requesterPhone?: string
): Promise<string[]> {
  const botPnDigits = client.botJid().split('@')[0]?.split(':')[0] ?? '';
  const botLidDigits = client.botLid().split('@')[0]?.split(':')[0] ?? '';

  const pickNonBot = (participants: readonly { id: string; jid?: string; lid?: string; phoneNumber?: string }[]) =>
    participants.filter((p) => {
      const pDigits = (p.jid || p.id || '').split('@')[0]?.split(':')[0] ?? '';
      const pLidDigits = (p.lid || '').split('@')[0]?.split(':')[0] ?? '';
      const pPnDigits = (p.phoneNumber || '').split('@')[0]?.split(':')[0] ?? '';
      if (botPnDigits && (pDigits === botPnDigits || pPnDigits === botPnDigits)) return false;
      if (botLidDigits && (pDigits === botLidDigits || pLidDigits === botLidDigits)) return false;
      return true;
    });

  // Always prefer a fresh roster: a member who joined since the last cache
  // makes the offer's group_info stale, which the server nacks with 412.
  let meta = await client.group
    .metadata(groupJid)
    .catch(() => client.group.cachedMetadata(groupJid));
  let nonBotParticipants = pickNonBot(meta.participants);

  const targets: string[] = [];
  const addTarget = (jid: string | null | undefined): void => {
    if (jid && !targets.includes(jid)) targets.push(jid);
  };

  if (requesterPhone) {
    const reqDigits = requesterPhone.replace(/[^0-9]/g, '');
    const findReq = (list: typeof nonBotParticipants) =>
      list.find((p) => {
        const pDigits = (p.jid || p.id || '').split('@')[0]?.split(':')[0] ?? '';
        const pPnDigits = (p.phoneNumber || '').split('@')[0]?.split(':')[0] ?? '';
        return pDigits === reqDigits || pPnDigits === reqDigits;
      });

    let reqMember = findReq(nonBotParticipants);
    if (!reqMember) {
      // Refresh group metadata once when cached metadata is stale
      const fresh = await client.group.metadata(groupJid).catch(() => null);
      if (fresh) {
        meta = fresh;
        nonBotParticipants = pickNonBot(meta.participants);
        reqMember = findReq(nonBotParticipants);
      }
    }
    if (reqMember) {
      console.log(
        `[music] requester resolved jid=${reqMember.jid ?? '-'} lid=${reqMember.lid ?? '-'} pn=${reqMember.phoneNumber ?? '-'}`
      );
      addTarget(reqMember.lid || reqMember.jid || reqMember.id);
    } else if (reqDigits) {
      const lid = await client.pnToLid(`${reqDigits}@s.whatsapp.net`).catch(() => '');
      if (lid.endsWith('@lid')) addTarget(lid);
    }
  }

  // WhatsApp validates the <group_info> roster against the full group
  // membership: a partial list is nacked 412. But a ringing call has a
  // connected limit (~32), so a bigger group is nacked 427 with the full
  // roster. Above the cap we cannot start a call at all: join one instead.
  const groupSize = meta.participants.length;
  if (groupSize > GROUP_CALL_MAX_START_SIZE) {
    console.log(
      `[music] group ${groupJid} has ${groupSize} members (limit ${GROUP_CALL_MAX_START_SIZE}); refusing to start a voice chat`
    );
    return [];
  }

  for (const p of nonBotParticipants) {
    if (targets.length >= GROUP_CALL_MAX_TARGETS) break;
    addTarget(p.lid || p.jid || p.id);
  }

  return targets;
}

function pruneEndedCalls(
  voip: NonNullable<ZapoClientAdapter['voip']>,
  state: GroupMusicState
): void {
  for (const cid of Array.from(state.callIds.keys())) {
    const cur = voip.getCall(cid);
    const callState = cur?.stateData?.state ?? cur?.state;
    if (!cur || callState === CallState.Ended) {
      state.callIds.delete(cid);
      if (state.callId === cid) state.callId = null;
    }
  }
  if (!state.callId && state.callIds.size > 0) {
    state.callId = state.callIds.keys().next().value ?? null;
  }
  if (state.callIds.size === 0) {
    state.callActive = false;
  }
}

async function ensureGroupVoiceCall(
  client: ZapoClientAdapter,
  state: GroupMusicState,
  requesterPhone?: string
): Promise<string | null> {
  const voip = client.voip;
  if (!voip) return null;
  pruneEndedCalls(voip, state);
  if (state.callId) return state.callId;

  // Reuse an already-active call leg in this group instead of starting a
  // second one (which fails with "max concurrent calls reached").
  const existing = voip
    .getCalls()
    .find(
      (c: { callId: string; groupJid?: string; stateData?: { state?: string } }) =>
        c.groupJid === state.groupJid &&
        c.stateData?.state !== CallState.Ended
    );
  if (existing) {
    state.callIds.set(existing.callId, 'group');
    state.callId = existing.callId;
    state.isGroupCall = true;
    console.log(
      `[music] reusing existing call ${existing.callId} in ${state.groupJid}`
    );
    return existing.callId;
  }

  const canVoip = await client.isVoipMediaAvailable();
  if (!canVoip) return null;

  ensureCallListeners(client);

  if (Date.now() < state.groupCallBlockedUntil) return null;

  // Group call only: open a call in this group and ring the requester into
  // it. Everyone else joins from the green "Join" banner. There is no
  // 1-to-1 fallback - if WhatsApp refuses the group offer we back off and
  // play as chat audio instead.
  for (let attempt = 1; attempt <= GROUP_CALL_ATTEMPTS; attempt++) {
    // The server validates our <group_info> against the group's current
    // membership, so a stale roster is nacked with 412. Always start from
    // fresh metadata (the documented remedy for 412).
    await client.group.metadata(state.groupJid).catch(() => null);
    const targets = await resolveCallTargets(client, state.groupJid, requesterPhone);
    if (targets.length === 0) return null;
    console.log(
      `[music] group call attempt ${attempt}: group=${state.groupJid} ring=${targets.join(',')} self=${client.botLid() || client.botJid()}`
    );

    try {
      const groupCallId = await voip.startCall({
        groupJid: state.groupJid,
        participants: targets.map((jid) => ({ jid })),
        isVideo: false,
      });
      state.callId = groupCallId;
      state.callIds.set(groupCallId, 'group');
      state.isGroupCall = true;
      const endedEarly = await waitForCallReady(
        client,
        voip,
        groupCallId,
        GROUP_CALL_READY_TIMEOUT_MS
      );
      if (!endedEarly) {
        state.joinRequired = false;
        console.log(`[music] group call started ${groupCallId} for ${state.groupJid}`);
        return groupCallId;
      }
      const ended = voip.getCall(groupCallId);
      console.warn(
        `[music] group call ${groupCallId} ended early on attempt ${attempt} (state=${ended?.stateData?.state ?? 'unknown'}, reason=${ended?.stateData?.endReason ?? 'unknown'}) for ${state.groupJid}`
      );
      state.callIds.delete(groupCallId);
      state.callId = null;
      // The server refused the offer (e.g. 411: a voice chat is already
      // running). Retrying cannot help: wait for a ring so we can join.
      if (ended?.stateData?.endReason === 'setup_failed') {
        state.joinRequired = true;
        return null;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[music] group call offer failed on attempt ${attempt} for ${state.groupJid}: ${message}`
      );
      state.callId = null;
      if (/max concurrent calls/i.test(message)) {
        const calls = voip.getCalls();
        console.warn(
          `[music] concurrent limit, known calls: ${
            calls
              .map(
                (c: { callId: string; groupJid?: string; stateData?: { state?: string } }) =>
                  `${c.callId}:${c.groupJid ?? '-'}:${c.stateData?.state ?? '-'}`
              )
              .join(' | ') || 'none'
          }`
        );
        const existing = calls.find(
          (c: { callId: string; groupJid?: string; stateData?: { state?: string } }) =>
            c.stateData?.state !== CallState.Ended
        );
        if (existing) {
          state.callIds.set(existing.callId, 'group');
          state.callId = existing.callId;
          state.isGroupCall = true;
          return existing.callId;
        }
      }
      if (/not connected/i.test(message)) {
        // The session dropped mid-send (e.g. another instance replaced it);
        // wait for the reconnect instead of burning the remaining attempts.
        const back = await waitForSocket(client, SOCKET_WAIT_TIMEOUT_MS);
        console.log(`[music] socket ${back ? 'restored' : 'still down'}, ${back ? 'retrying' : 'giving up'} group call`);
      } else {
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }
  }

  state.groupCallBlockedUntil = Date.now() + GROUP_CALL_BLOCK_TTL_MS;
  return null;
}

async function streamTrackViaVoip(
  client: ZapoClientAdapter,
  state: GroupMusicState,
  audioPath: string,
  callId: string
): Promise<void> {
  const voip = client.voip!;
  if (!voip.getCall(callId)) return;
  console.log(`[music] streaming into ${callId} (${state.callIds.size} call leg(s))`);
  state.callActive = true;
  for (const cid of state.callIds.keys()) {
    try {
      voip.setExternalAudioMode(cid, true);
    } catch {
      // ignore if a call just ended
    }
  }
  const { pauseMs, resumeMs } = voip.getFeedWatermarksMs();

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpegPath(),
      [
        '-v',
        'error',
        '-i',
        audioPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(VOIP_SAMPLE_RATE),
        '-f',
        'f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    state.ffmpegProc = proc;
    console.log(`[music] ffmpeg started pid=${proc.pid ?? '-'} for ${audioPath}`);

    // Pre-allocated scratch buffers to avoid per-20ms heap churn
    const samples = new Float32Array(VOIP_CHUNK_SAMPLES);
    let ring = Buffer.allocUnsafe(65_536);
    let ringLen = 0;
    let pausedForBackpressure = false;

    const pump = async (chunk: Buffer) => {
      if (state.skipRequested || state.stopRequested) return;
      if (ringLen + chunk.length > ring.length) {
        const nextCap = Math.max(ring.length * 2, ringLen + chunk.length);
        const grown = Buffer.allocUnsafe(nextCap);
        ring.copy(grown, 0, 0, ringLen);
        ring = grown;
      }
      chunk.copy(ring, ringLen);
      ringLen += chunk.length;

      let readOff = 0;
      while (ringLen - readOff >= VOIP_CHUNK_BYTES) {
        if (state.skipRequested || state.stopRequested) return;

        while (state.isPaused && !state.skipRequested && !state.stopRequested) {
          await new Promise((r) => setTimeout(r, 100));
        }
        if (state.skipRequested || state.stopRequested) return;

        const volFactor = Math.max(0.1, Math.min(2.0, state.volume / 100));
        for (let i = 0; i < VOIP_CHUNK_SAMPLES; i++) {
          samples[i] = ring.readFloatLE(readOff + i * 4) * volFactor;
        }
        readOff += VOIP_CHUNK_BYTES;

        pruneEndedCalls(voip, state);
        if (state.callIds.size === 0) {
          if (!proc.killed) proc.kill('SIGKILL');
          return;
        }

        let bufferedMs = 0;
        for (const cid of Array.from(state.callIds.keys())) {
          try {
            const b = voip.feedLiveAudio(cid, samples);
            if (b > bufferedMs) bufferedMs = b;
          } catch (err: unknown) {
            console.warn(
              `[music] feedLiveAudio failed for ${cid}: ${err instanceof Error ? err.message : String(err)}`
            );
            state.callIds.delete(cid);
            if (state.callId === cid) {
              state.callId = state.callIds.keys().next().value ?? null;
            }
          }
        }
        if (state.callIds.size === 0) {
          if (!proc.killed) proc.kill('SIGKILL');
          return;
        }

        if (bufferedMs >= pauseMs && !pausedForBackpressure) {
          pausedForBackpressure = true;
          proc.stdout.pause();
          while (!state.skipRequested && !state.stopRequested) {
            pruneEndedCalls(voip, state);
            if (state.callIds.size === 0) {
              if (!proc.killed) proc.kill('SIGKILL');
              return;
            }
            let liveMs = 0;
            for (const cid of Array.from(state.callIds.keys())) {
              try {
                const m = voip.getLiveBufferMs(cid);
                if (m > liveMs) liveMs = m;
              } catch {
                state.callIds.delete(cid);
              }
            }
            if (liveMs <= resumeMs) break;
            await new Promise((r) => setTimeout(r, 25));
          }
          pausedForBackpressure = false;
          if (!state.skipRequested && !state.stopRequested && state.callIds.size > 0) {
            proc.stdout.resume();
          }
        }
      }

      if (readOff > 0) {
        const rem = ringLen - readOff;
        if (rem > 0) {
          ring.copy(ring, 0, readOff, ringLen);
        }
        ringLen = rem;
      }
    };

    let chain = Promise.resolve();
    proc.stdout.on('data', (chunk: Buffer) => {
      chain = chain.then(() => pump(chunk)).catch(() => {});
    });

    proc.on('error', reject);
    proc.on('close', (code, signal) => {
      console.log(`[music] ffmpeg closed code=${code ?? '-'} signal=${signal ?? '-'}`);
      void chain.finally(() => {
        if (state.ffmpegProc === proc) state.ffmpegProc = null;
        resolve();
      });
    });
  });
}

/** Downloads the video file once (at the server profile's quality); ffmpeg then reads it locally. */
async function acquireVideo(
  track: MusicTrack,
  profile: VideoProfile
): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  const dl = await youtubeDl(track.url, { quality: `${profile.height}p`, maxBytes: Infinity });
  return { filePath: dl.filePath, cleanup: dl.cleanup };
}

/**
 * Streams a track as video into the active call alongside the audio pump.
 * Enables the bot camera (or screen share when MUSIC_VIDEO_MODE=share),
 * encodes H.264 Annex-B with ffmpeg, splits access units, and feeds them.
 * Resolves when the encoder ends or the track is skipped/stopped.
 */
async function streamVideoViaVoip(
  client: ZapoClientAdapter,
  state: GroupMusicState,
  videoPath: string,
  callId: string,
  profile: VideoProfile
): Promise<void> {
  const voip = client.voip!;
  if (!voip.getCall(callId) || !voip.setVideoEnabled || !voip.feedLiveVideo) {
    console.warn('[video] voip coordinator cannot send video');
    return;
  }

  const shareMode = process.env.MUSIC_VIDEO_MODE === 'share';
  for (const cid of Array.from(state.callIds.keys())) {
    try {
      await voip.setVideoEnabled(cid, true);
      if (shareMode && voip.setScreenShare) await voip.setScreenShare(cid, true);
      console.log(`[video] camera ${shareMode ? 'share' : 'on'} enabled for ${cid}`);
    } catch (err: unknown) {
      console.warn(
        `[video] enable video failed for ${cid}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  await new Promise<void>((resolve) => {
    const proc = spawn(
      ffmpegPath(),
      ffmpegVideoArgs(videoPath, {
        width: widthForHeight(profile.height),
        height: profile.height,
        fps: profile.fps,
      }),
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    state.videoProc = proc;
    console.log(`[video] ffmpeg started pid=${proc.pid ?? '-'} for ${videoPath}`);

    const splitter = new AnnexBSplitter();
    let frames = 0;
    let packets = 0;
    let loggedFirst = false;

    const feed = (unit: Uint8Array): void => {
      if (state.skipRequested || state.stopRequested) return;
      pruneEndedCalls(voip, state);
      const timestampUs = Math.round((frames * 1_000_000) / profile.fps);
      for (const cid of Array.from(state.callIds.keys())) {
        try {
          const sent = voip.feedLiveVideo!(cid, unit, timestampUs) ?? 0;
          packets += sent;
          if (sent > 0 && !loggedFirst) {
            loggedFirst = true;
            console.log(`[video] first frame went out: ${sent} packets to ${cid}`);
          }
        } catch (err: unknown) {
          console.warn(
            `[video] feedLiveVideo failed for ${cid}: ${err instanceof Error ? err.message : String(err)}`
          );
          state.callIds.delete(cid);
        }
      }
      frames += 1;
      if (voip.requestVideoKeyFrame && frames % 45 === 0) {
        for (const cid of Array.from(state.callIds.keys())) {
          try {
            voip.requestVideoKeyFrame(cid);
          } catch {
            // ignore: next GOP keyframe arrives within a second anyway
          }
        }
      }
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      for (const unit of splitter.push(chunk)) feed(unit);
    });

    proc.on('error', (err: Error) => {
      console.warn(`[video] ffmpeg error: ${err.message}`);
      resolve();
    });
    proc.on('close', (code, signal) => {
      for (const unit of splitter.flush()) feed(unit);
      console.log(
        `[video] ffmpeg closed code=${code ?? '-'} signal=${signal ?? '-'} frames=${frames} packets=${packets}`
      );
      if (state.videoProc === proc) state.videoProc = null;
      resolve();
    });

    proc.stderr.on('data', () => undefined);
  });

  if (shareMode && voip.setScreenShare) {
    for (const cid of Array.from(state.callIds.keys())) {
      await Promise.resolve(voip.setScreenShare?.(cid, false)).catch(() => undefined);
    }
  }
  for (const cid of Array.from(state.callIds.keys())) {
    await Promise.resolve(voip.setVideoEnabled?.(cid, false)).catch(() => undefined);
  }
}

async function sendNowPlayingCard(
  client: ZapoClientAdapter,
  state: GroupMusicState,
  track: MusicTrack
): Promise<void> {
  const modeLabel =
    state.mode === 'voip' ? '🎙️ Group Voice Call (Zapo VoIP)' : '🔊 Group Chat Audio';
  const isRadio = track.source === 'radio';
  const text = isRadio
    ? `Now Playing\nStation: ${track.title}\nChannel: ${track.author}\nDuration: Live\nRequested By: ${track.requestedBy}\nMode: ${modeLabel}\nQueue: ${state.queue.length} upcoming • Vol ${state.volume}%`
    : `Now Playing\nTrack: ${track.title}\nChannel: ${track.author}\nDuration: ${track.durationSec ? formatDuration(track.durationSec) : 'Live / Auto'}\nRequested By: ${track.requestedBy}\nMode: ${modeLabel}${track.video ? ` • 📺 Video ${currentVideoProfile().label}` : ''}\nQueue: ${state.queue.length} upcoming • Vol ${state.volume}% • Loop ${state.loopMode}`;

  const sections = [
    {
      title: 'Playback Controls',
      rows: [
        {
          id: 'cmd:togglepause',
          title: state.isPaused
            ? isRadio
              ? '▶️ Resume Radio'
              : '▶️ Resume / Play'
            : isRadio
              ? '⏸️ Pause Radio'
              : '⏸️ Pause / Play',
          description: isRadio ? 'Pause or resume the live station' : 'Toggle pause or resume playback',
        },
        {
          id: 'cmd:skip',
          title: isRadio ? '⏭️ Skip Station' : '⏭️ Skip Track',
          description: isRadio
            ? 'Skip (or vote-skip) the current station'
            : 'Skip (or vote-skip) the current song',
        },
        {
          id: 'cmd:stop',
          title: '⏹️ Stop & Leave',
          description: isRadio
            ? 'Stop radio, clear queue, and leave call'
            : 'Stop music, clear queue, and leave call',
        },
      ],
    },
    isRadio
      ? {
          title: 'Radio Controls',
          rows: [
            {
              id: 'cmd:radio',
              title: '📻 Change Station',
              description: 'Browse countries and stations',
            },
            {
              id: 'cmd:queue',
              title: '🎵 View Queue',
              description: 'See what is queued after the station',
            },
          ],
        }
      : {
          title: 'Loop Controls',
          rows: [
            {
              id: 'cmd:loop track',
              title: '🔂 Loop Track',
              description: 'Repeat the current song',
            },
            {
              id: 'cmd:loop queue',
              title: '🔁 Loop Queue',
              description: 'Repeat the entire queue',
            },
            {
              id: 'cmd:stoploop',
              title: '🚫 Stop Loop',
              description: 'Turn off repeat mode',
            },
          ],
        },
  ];

  await client
    .send(state.groupJid)
    .list({
      title: isRadio ? '📻 Radio player' : '🎧 Music player',
      text,
      footer: isRadio
        ? `Vol ${state.volume}% · Queue: ${state.queue.length}`
        : `Vol ${state.volume}% · Loop: ${state.loopMode} · Queue: ${state.queue.length}`,
      buttonText: '🎛️ Controls',
      sections,
    })
    .then(undefined, () => null);
}

async function acquireAudio(state: GroupMusicState, track: MusicTrack): Promise<string> {
  // Radio stations are live streams: hand the URL straight to ffmpeg.
  if (track.source === 'radio') return track.url;
  if (state.cachedAudio && state.cachedAudio.trackId === track.id) {
    const fp = state.cachedAudio.filePath;
    if (fs.existsSync(fp)) return fp;
    state.cachedAudio = null;
  }
  if (state.prefetched && state.prefetched.trackId === track.id) {
    const pending = state.prefetched.promise;
    state.prefetched = null;
    const dl = await pending;
    return dl.filePath;
  }
  const dl = await youtubeAudioDl(track.url);
  return dl.filePath;
}

function maybePrefetchNext(state: GroupMusicState, currentTrack: MusicTrack): void {
  if (state.stopRequested || state.queue.length === 0) return;

  // Find the current track's position in the queue to prefetch what comes after it
  const currentIndex = state.queue.findIndex((t) => t.id === currentTrack.id);
  if (currentIndex < 0) return;
  const nextIndex = currentIndex + 1;
  if (nextIndex >= state.queue.length) return;

  const upcoming = state.queue[nextIndex]!;
  if (upcoming.source === 'radio') return;
  if (state.prefetched && state.prefetched.trackId === upcoming.id) return;

  if (state.prefetched) {
    const oldPromise = state.prefetched.promise;
    void oldPromise.then((r) => fs.promises.unlink(r.filePath).catch(() => {})).catch(() => {});
  }

  const promise = youtubeAudioDl(upcoming.url);
  // Prevent unhandled rejection if track is skipped/stopped before await
  void promise.catch(() => {});
  state.prefetched = { trackId: upcoming.id, promise };
}

async function runGroupLoop(client: ZapoClientAdapter, state: GroupMusicState): Promise<void> {
  if (state.isPlaying) return;
  state.isPlaying = true;
  musicQueueManager.clearIdleTimer(state);

  try {
    while (!state.stopRequested) {
      const next = musicQueueManager.advance(state, { skipped: state.skipRequested });
      if (!next) break;

      state.startedAtMs = Date.now();
      state.skipRequested = false;
      state.skipVotes.clear();

      // Video tracks get the server profile's duration limit (spec-based);
      // anything over it falls back to audio-only with a note. Plain audio
      // tracks keep the 7-minute rule.
      const profile = currentVideoProfile();
      const wantVideo =
        next.video === true &&
        profile.allowVideo &&
        (next.durationSec === 0 || next.durationSec <= profile.maxDurationSec);
      if (next.video && !wantVideo) {
        await client
          .send(state.groupJid)
          .text(
            profile.allowVideo
              ? `📺 *${next.title}* is ${formatDuration(next.durationSec)} - over this server's video limit (${formatDuration(profile.maxDurationSec)} @ ${profile.label}). Playing audio only.`
              : `📺 Video is disabled on this server. Playing *${next.title}* as audio only.`
          )
          .then(undefined, () => null);
      }

      // Playlist entries can have an unknown duration at queue time: skip
      // anything that turns out to be 7 minutes or longer.
      if (!next.video && next.durationSec > MAX_TRACK_SECONDS) {
        await client
          .send(state.groupJid)
          .text(`⏭️ Skipped *${next.title}*: it is longer than 7 minutes.`)
          .then(undefined, () => null);
        continue;
      }

      let audioFile: string | null = null;
      let waitForRing = false;
      try {
        audioFile = await acquireAudio(state, next);
        maybePrefetchNext(state, next);

        let callId: string | null = null;
        try {
          callId = await ensureGroupVoiceCall(client, state, next.requestedByPhone);
        } catch (err: unknown) {
          console.warn(
            `[music] VoIP group call failed for ${state.groupJid}, using chat fallback:`,
            err instanceof Error ? err.message : String(err)
          );
          callId = null;
        }

        // No call to stream into: a ring can still bring one, so accept the
        // next invite in this group while the track is queued.
        if (!callId) markAwaitingJoin(state.groupJid);

        if (!callId && state.joinRequired) {
          // A voice chat is already running in this group: no mp3 fallback,
          // wait for a ring so the bot can join it and play this track.
          state.joinRequired = false;
          waitForRing = true;
          state.queue.unshift(next);
          await client
            .send(state.groupJid)
            .text('🎙️ A voice chat is already running in this group. Ring me (voice call) and I will join it and play your song.')
            .then(undefined, () => null);
        } else if (callId) {
          state.mode = 'voip';
          await sendNowPlayingCard(client, state, next);
          if (next.source === 'radio') {
            // Live streams drop: reconnect a few times before moving on.
            for (let attempt = 1; attempt <= 5; attempt += 1) {
              await streamTrackViaVoip(client, state, audioFile, callId);
              if (state.skipRequested || state.stopRequested || state.callIds.size === 0) break;
              console.warn(`[music] radio stream ended, reconnect ${attempt}/5 for ${state.groupJid}`);
              await new Promise((r) => setTimeout(r, 2_000));
            }
          } else if (wantVideo) {
            let video: Awaited<ReturnType<typeof acquireVideo>> | null = null;
            try {
              video = await acquireVideo(next, profile);
            } catch (err: unknown) {
              console.warn(
                `[video] download failed for ${state.groupJid}, audio only: ${err instanceof Error ? err.message : String(err)}`
              );
              await client
                .send(state.groupJid)
                .text(`📺 Could not load the video for *${next.title}* - playing audio only.`)
                .then(undefined, () => null);
            }
            if (video) {
              try {
                await Promise.all([
                  streamTrackViaVoip(client, state, audioFile, callId),
                  streamVideoViaVoip(client, state, video.filePath, callId, profile),
                ]);
              } finally {
                await video.cleanup().catch(() => undefined);
              }
            } else {
              await streamTrackViaVoip(client, state, audioFile, callId);
            }
          } else {
            await streamTrackViaVoip(client, state, audioFile, callId);
          }
        } else if (!state.skipRequested && !state.stopRequested) {
          state.mode = 'chat';
          if (process.env.MUSIC_CHAT_AUDIO_FALLBACK === 'false') {
            // Call-only mode: no misleading now-playing card, never post audio.
            await client
              .send(state.groupJid)
              .text('🎙️ Could not open the group voice call, so the track was skipped.')
              .then(undefined, () => null);
          } else {
            await sendNowPlayingCard(client, state, next);
            await client.send(state.groupJid).audio(audioFile, {
              ptt: false,
              ...(next.durationSec ? { seconds: next.durationSec } : {}),
            });
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await client
          .send(state.groupJid)
          .text(`❌ Failed to play *${next.title}*: ${msg}`)
          .then(undefined, () => null);
      } finally {
        if (audioFile && next.source !== 'radio') {
          if (!state.stopRequested && !state.skipRequested && state.loopMode === 'track') {
            state.cachedAudio = { trackId: next.id, filePath: audioFile };
          } else {
            if (state.cachedAudio?.filePath === audioFile) {
              state.cachedAudio = null;
            }
            await fs.promises.unlink(audioFile).catch(() => {});
          }
        }
      }

      if (waitForRing) break;
    }
  } finally {
    state.isPlaying = false;
    state.current = null;
    state.startedAtMs = 0;
    state.skipVotes.clear();

    if (state.stopRequested && state.callIds.size > 0 && client.voip) {
      for (const cid of Array.from(state.callIds.keys())) {
        await client.voip.leaveCall(cid).catch(() => null);
      }
      state.callIds.clear();
      state.callId = null;
      state.callActive = false;
    } else if (state.callIds.size > 0 && client.voip) {
      // Auto-leave idle voice call after inactivity
      musicQueueManager.clearIdleTimer(state);
      state.idleTimer = setTimeout(() => {
        if (!state.isPlaying && state.callIds.size > 0 && client.voip) {
          for (const cid of Array.from(state.callIds.keys())) {
            void client.voip.leaveCall(cid).catch(() => null);
          }
          state.callIds.clear();
          state.callId = null;
          state.callActive = false;
          void client
            .send(state.groupJid)
            .text(
              `Voice Call Left\nReason: No songs were queued after playback ended.\nTip: Use mplay <song> anytime to start a new session!`
            )
            .then(undefined, () => null);
        }
      }, MUSIC_LIMITS.IDLE_LEAVE_MS);
      state.idleTimer.unref?.();
    }
    state.stopRequested = false;
  }
}

/**
 * A video stream hosted on a WhatsApp call link (see startVideoLink).
 * One per group; starting a new one replaces the old.
 */
interface LinkStreamState {
  readonly groupJid: string;
  readonly callId: string;
  videoProc: ReturnType<typeof spawn> | null;
  audioProc: ReturnType<typeof spawn> | null;
  silenceTimer: NodeJS.Timeout | null;
  stopRequested: boolean;
}

const linkStreams = new Map<string, LinkStreamState>();

function linkRequestId(): string {
  return randomBytes(16).toString('hex').toUpperCase();
}

async function runLinkStream(
  client: ZapoClientAdapter,
  state: LinkStreamState,
  track: MusicTrack,
  profile: VideoProfile
): Promise<void> {
  const voip: any = client.voip;
  let videoFile: { filePath: string; cleanup: () => Promise<void> } | null = null;
  let finishedNaturally = false;
  let audioStarted = false;

  try {
    videoFile = await acquireVideo(track, profile);

    // No silence keeper: queued silence would sit ahead of the real audio
    // in the jitter buffer and push voices late against the picture.

    // Encoders start only when the call goes active (a peer joined via the
    // link) so both content clocks begin together.
    const activeDeadline = Date.now() + 10 * 60_000;
    let active = false;
    while (Date.now() < activeDeadline && !state.stopRequested) {
      const st: any = voip.getCall(state.callId);
      const callState: string | undefined = st?.stateData?.state ?? st?.state;
      if (callState === 'active') {
        active = true;
        break;
      }
      if (!st || callState === 'ended') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!active) {
      if (!state.stopRequested) {
        await client
          .send(state.groupJid)
          .text('📺 No one joined the video call in time - stream cancelled.')
          .then(undefined, () => null);
      }
      return;
    }

    // Default +300ms: audio playout sits behind the jitter buffer while
    // video renders on content timestamps, so voices lag without a trim.
    const audioDelayMs = Math.floor(
      Number(process.env.MUSIC_VIDEO_AUDIO_DELAY_MS ?? 300) || 0
    );
    const { pauseMs } = voip.getFeedWatermarksMs();
    let ring = Buffer.allocUnsafe(262144);
    let ringLen = 0;
    const samples = new Float32Array(320);
    let drainChain: Promise<void> = Promise.resolve();
    // Optional A/V alignment trim: positive MUSIC_VIDEO_AUDIO_DELAY_MS drops
    // that many ms of initial audio (use when voices lag the picture).
    let trimRemaining =
      Math.max(0, audioDelayMs) * 64;
    const drain = async (): Promise<void> => {
      while (ringLen >= 1280 && !state.stopRequested) {
        try {
          let bufferedMs = voip.getLiveBufferMs(state.callId);
          while (bufferedMs > pauseMs && !state.stopRequested) {
            await new Promise((r) => setTimeout(r, 10));
            bufferedMs = voip.getLiveBufferMs(state.callId);
          }
        } catch {
          return;
        }
        if (state.stopRequested) return;
        if (trimRemaining > 0) {
          const drop = Math.min(trimRemaining, ringLen - (ringLen % 4));
          if (drop > 0) {
            ring.copy(ring, 0, drop, ringLen);
            ringLen -= drop;
            trimRemaining -= drop;
            continue;
          }
        }
        for (let i = 0; i < 320; i += 1) samples[i] = ring.readFloatLE(i * 4);
        ring.copy(ring, 0, 1280, ringLen);
        ringLen -= 1280;
        if (ringLen < 64000) state.audioProc?.stdout?.resume();
        try {
          voip.feedLiveAudio(state.callId, samples);
        } catch {
          return;
        }
      }
    };

    const spawnAudio = (): void => {
      if (audioStarted || state.stopRequested) return;
      audioStarted = true;
      state.audioProc = spawn(
        ffmpegPath(),
        [
          '-v', 'error',
          '-re',
          '-i', videoFile!.filePath,
          '-vn', '-ac', '1', '-ar', '16000',
          '-f', 'f32le', 'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      state.audioProc.stderr?.on('data', () => undefined);
      state.audioProc.stdout?.on('data', (chunk: Buffer) => {
        if (ringLen + chunk.length > ring.length) {
          const grown = Buffer.allocUnsafe(Math.max(ring.length * 2, ringLen + chunk.length));
          ring.copy(grown, 0, 0, ringLen);
          ring = grown;
        }
        chunk.copy(ring, ringLen);
        ringLen += chunk.length;
        if (ringLen > 256000) state.audioProc?.stdout?.pause();
        drainChain = drainChain.then(drain, drain);
      });
    };

    await new Promise<void>((resolve) => {
      const proc = spawn(
        ffmpegPath(),
        [
          '-re',
          ...ffmpegVideoArgs(videoFile!.filePath, {
            width: widthForHeight(profile.height),
            height: profile.height,
            fps: profile.fps,
          }),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      state.videoProc = proc;
      const splitter = new AnnexBSplitter();
      let frames = 0;
      let packets = 0;
      let firstSentLogged = false;

      proc.stdout?.on('data', (chunk: Buffer) => {
        for (const unit of splitter.push(chunk)) {
          if (state.stopRequested) return;
          // Content-time timestamps (frame n at n/fps) so receiver lip-sync
          // aligns with audio content starting at the first packet.
          const timestampUs = Math.round((frames * 1_000_000) / profile.fps);
          try {
            const sent: number = voip.feedLiveVideo(state.callId, unit, timestampUs) ?? 0;
            packets += sent;
            if (sent > 0 && !firstSentLogged) {
              firstSentLogged = true;
              console.log(`[video-link] first frame on wire: ${sent} packets (${profile.label})`);
              // Negative delay = hold audio start (voice was leading);
              // positive delay trims initial audio in drain (voice lagging).
              if (audioDelayMs < 0) setTimeout(spawnAudio, -audioDelayMs);
              else spawnAudio();
            }
          } catch (err: unknown) {
            console.warn(
              `[video-link] feed failed: ${err instanceof Error ? err.message : String(err)}`
            );
            return;
          }
          frames += 1;
          if (frames % 48 === 0) {
            try {
              voip.requestVideoKeyFrame?.(state.callId);
            } catch {
              // ignore
            }
          }
        }
      });
      proc.on('error', (err: Error) => console.warn(`[video-link] ffmpeg error: ${err.message}`));
      proc.stderr?.on('data', () => undefined);
      proc.on('close', () => resolve());
      if (state.stopRequested && !proc.killed) proc.kill('SIGKILL');
    });
    finishedNaturally = !state.stopRequested;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[video-link] stream failed for ${state.groupJid}: ${msg}`);
    if (!state.stopRequested) {
      await client
        .send(state.groupJid)
        .text(`📺 Video stream failed: ${msg}`)
        .then(undefined, () => null);
    }
  } finally {
    if (state.silenceTimer) clearInterval(state.silenceTimer);
    if (state.videoProc && !state.videoProc.killed) state.videoProc.kill('SIGKILL');
    if (state.audioProc && !state.audioProc.killed) state.audioProc.kill('SIGKILL');
    if (videoFile) await videoFile.cleanup().catch(() => undefined);
    if (linkStreams.get(state.groupJid) === state) linkStreams.delete(state.groupJid);
    await voip?.leaveCall?.(state.callId).catch(() => undefined);
    if (finishedNaturally) {
      await client
        .send(state.groupJid)
        .text('📺 Video stream finished.')
        .then(undefined, () => null);
    }
  }
}

export class MusicPlayerService {
  static async enqueueAndPlay(params: {
    client: ZapoClientAdapter;
    groupJid: string;
    query: string;
    requestedBy: string;
    requestedByPhone: string;
    isPrivileged: boolean;
    /** Stream as video (subject to the server video profile limits). */
    video?: boolean;
  }): Promise<
    | {
        track: MusicTrack;
        position: number;
        startedNow: boolean;
        joinHint?: boolean;
        /** Tracks added by this call: more than 1 for a playlist. */
        queuedCount?: number;
      }
    | { error: string }
  > {
    const state = musicQueueManager.getOrCreate(params.groupJid);

    // A voice chat started moments ago is still ringing (silent, ~45s): join
    // it before deciding whether a new call could be started. Joining needs
    // no roster, so this also works in groups above the start cap.
    const voip = params.client.voip;
    let joinFailed = false;
    if (voip && state.callIds.size === 0) {
      pruneEndedCalls(voip, state);
      const calls = voip
        .getCalls()
        .filter(
          (call: { callId: string; groupJid?: string; stateData?: { state?: string } }) =>
            call.groupJid === params.groupJid
        );
      // Already in the running voice chat: reuse the leg instead of trying to
      // start a second call (which fails with "max concurrent calls reached").
      const ongoing = calls.find((call) => call.stateData?.state === CallState.Active);
      const ringing = calls.find(
        (call) =>
          call.stateData?.state === CallState.IncomingRinging ||
          call.stateData?.state === CallState.Ringing
      );
      const anyLive = calls.find(
        (c: { callId: string; groupJid?: string; stateData?: { state?: string } }) =>
          c.stateData?.state !== CallState.Ended
      );
      // A remembered invite can be joined even after its ring window, while
      // the voice chat goes on (the call-section Join button does the same).
      const rememberedId = ongoing || ringing || anyLive ? null : takePendingCall(params.groupJid);
      const targetCallId = ongoing?.callId ?? ringing?.callId ?? anyLive?.callId ?? rememberedId;
      if (targetCallId) {
        try {
          if (ongoing) {
            // The leg already exists; only register it for the audio pump.
          } else if (ringing) {
            await voip.acceptCall(targetCallId);
          } else {
            await voip.joinCall(targetCallId);
          }
          clearAwaitingJoin(params.groupJid);
          state.joinRequired = false;
          forgetPendingCall(params.groupJid, targetCallId);
          state.callIds.set(targetCallId, 'group');
          state.callId = targetCallId;
          state.isGroupCall = true;
          console.log(
            `[music] joined voice chat ${targetCallId} in ${params.groupJid}`
          );
        } catch (err: unknown) {
          joinFailed = true;
          forgetPendingCall(params.groupJid, targetCallId);
          console.warn(
            `[music] could not join voice chat ${targetCallId}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    if (state.djOnly && !params.isPrivileged) {
      return { error: 'DJ-only mode is enabled in this group. Only admins can add tracks.' };
    }

    const meta = await params.client.group.cachedMetadata(params.groupJid).catch(() => null);
    const groupSize = meta?.participants.length ?? 0;
    const inCall = state.callIds.size > 0;
    const joinHint = !inCall && (groupSize > VOICE_CHAT_SELF_START_MAX || joinFailed);

    // Resolve first: a playlist URL becomes many tracks, a song name one.
    let tracks: MusicTrack[];
    if (isPlaylistUrl(params.query)) {
      const resolved = await resolvePlaylistTracks(
        params.query,
        params.requestedBy,
        params.requestedByPhone,
        params.video === true
      );
      if ('error' in resolved) return resolved;
      tracks = resolved.tracks;
    } else {
      const resolved = await tryResolveTrack(params.query, params.requestedBy, params.requestedByPhone, params.video === true);
      if ('error' in resolved) return resolved;
      tracks = [resolved.track];
    }

    let position: number;
    let queuedCount = 1;
    if (tracks.length > 1) {
      const res = musicQueueManager.enqueuePlaylist(params.groupJid, `Playlist (${tracks.length} tracks)`, tracks);
      if (!res.ok) return { error: res.reason };
      position = res.position;
      queuedCount = res.added;
    } else {
      const res = musicQueueManager.enqueue(params.groupJid, tracks[0]!, params.isPrivileged);
      if (!res.ok) return { error: res.reason };
      position = res.position;
    }

    // Big group without a call we are on, or a voice chat we could not join:
    // the user starts the voice chat and rings the bot. The tracks stay
    // queued and the auto-join listener starts playback after joining.
    if (joinHint) {
      markAwaitingJoin(params.groupJid);
      return {
        track: tracks[0]!,
        position,
        startedNow: false,
        joinHint: true,
        queuedCount,
      };
    }

    const startedNow = !state.isPlaying;
    if (startedNow) {
      state.stopRequested = false;
      void runGroupLoop(params.client, state);
    }
    return { track: tracks[0]!, position, startedNow, queuedCount };
  }

  /**
   * Queues a live radio station. Same queue and call lifecycle as songs:
   * the ffmpeg step reads the stream URL directly, and a dropped stream
   * reconnects in the group loop instead of advancing.
   */
  static async enqueueRadio(params: {
    client: ZapoClientAdapter;
    groupJid: string;
    station: RadioStation;
    requestedBy: string;
    requestedByPhone: string;
    isPrivileged: boolean;
  }): Promise<
    | { track: MusicTrack; position: number; startedNow: boolean; joinHint?: boolean }
    | { error: string }
  > {
    const state = musicQueueManager.getOrCreate(params.groupJid);
    if (state.djOnly && !params.isPrivileged) {
      return { error: 'DJ-only mode is enabled in this group. Only admins can add tracks.' };
    }

    const meta = await params.client.group.cachedMetadata(params.groupJid).catch(() => null);
    const groupSize = meta?.participants.length ?? 0;
    const inCall = state.callIds.size > 0;
    const joinHint = !inCall && groupSize > VOICE_CHAT_SELF_START_MAX;

    const place = [params.station.state, params.station.country].filter(Boolean).join(', ');
    const track: MusicTrack = makeTrack({
      url: params.station.url,
      title: params.station.name,
      author: place ? `Radio · ${place}` : 'Radio',
      durationSec: 0,
      requestedBy: params.requestedBy,
      requestedByPhone: params.requestedByPhone,
    });
    const radioTrack: MusicTrack = { ...track, source: 'radio' };

    const res = musicQueueManager.enqueue(params.groupJid, radioTrack, params.isPrivileged);
    if (!res.ok) return { error: res.reason };

    if (joinHint) {
      markAwaitingJoin(params.groupJid);
      return { track: radioTrack, position: res.position, startedNow: false, joinHint: true };
    }

    const startedNow = !state.isPlaying;
    if (startedNow) {
      state.stopRequested = false;
      void runGroupLoop(params.client, state);
    }
    return { track: radioTrack, position: res.position, startedNow };
  }

  static skip(groupJid: string): boolean {
    const state = musicQueueManager.get(groupJid);
    if (!state || !state.isPlaying) return false;
    state.skipRequested = true;
    if (state.ffmpegProc && !state.ffmpegProc.killed) {
      state.ffmpegProc.kill('SIGKILL');
    }
    if (state.videoProc && !state.videoProc.killed) {
      state.videoProc.kill('SIGKILL');
    }
    return true;
  }

  /**
   * Registers the incoming-call auto-join listener for a client.
   * Call once at startup: silent voice chats arrive as lightweight offers and
   * must be joined even when no music session has run yet.
   */
  static watchIncomingCalls(client: ZapoClientAdapter): void {
    ensureCallListeners(client);
  }

  /**
   * Starts a video stream on a fresh WhatsApp call link: creates the link,
   * joins it (raw link_join + seeded voip joinable entry so media can
   * attach), and streams the resolved YouTube video into the call in the
   * background. The caller replies with `link.url` for users to open.
   * Encoders start when the first peer joins via the link.
   */
  static async startVideoLink(params: {
    client: ZapoClientAdapter;
    groupJid: string;
    query: string;
    requestedBy: string;
    requestedByPhone: string;
  }): Promise<{ link: string; track: MusicTrack } | { error: string }> {
    const resolved = await tryResolveTrack(
      params.query,
      params.requestedBy,
      params.requestedByPhone,
      true
    );
    if ('error' in resolved) return resolved;
    const track = resolved.track;
    const profile = currentVideoProfile();

    const voip: any = params.client.voip;
    if (!params.client.lowlevel || !voip?.manager) {
      return { error: 'Video links are unavailable on this server (voip media not attached).' };
    }

    // One link stream per group: replace any running one.
    await MusicPlayerService.stopVideoLink(params.client, params.groupJid).catch(() => false);

    let linkUrl: string;
    try {
      const link = await createCallLink(params.client, 'video', 20000);
      linkUrl = link.url;
    } catch (err: unknown) {
      return { error: `Could not create a call link: ${err instanceof Error ? err.message : String(err)}` };
    }

    const parsed = parseCallLink(linkUrl);
    if (!parsed) return { error: 'WhatsApp returned an unusable call link.' };

    // Raw link_join so we keep the full ack (group_info + roster) for seeding.
    let joinAck: any;
    try {
      joinAck = await params.client.lowlevel.query(
        {
          tag: 'call',
          attrs: { id: linkRequestId(), to: ':0@call' },
          content: [
            {
              tag: 'link_join',
              attrs: { token: parsed.token, media: 'video' },
              content: [
                { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
                { tag: 'video', attrs: { dec: 'H264', device_orientation: '0' } },
                { tag: 'net', attrs: { medium: '2' } },
                { tag: 'capability', attrs: { ver: '1' }, content: CAPABILITY_VIDEO_OFFER },
              ],
            },
          ],
        },
        20000
      );
    } catch (err: unknown) {
      return { error: `Could not join the call link: ${err instanceof Error ? err.message : String(err)}` };
    }

    const ackChildren: any[] = Array.isArray(joinAck.content) ? joinAck.content : [];
    const groupInfo: any = ackChildren.find((c: any) => c.tag === 'group_info');
    if (!groupInfo) {
      return { error: 'WhatsApp placed the bot in a waiting room - admit the bot from the call, then retry.' };
    }
    const callId: string = groupInfo.attrs['call-id'] ?? '';
    const callCreator: string = groupInfo.attrs['call-creator'] ?? '';

    const relay: any = parseRelayFromAck(joinAck as never);
    const roster: any = readGroupCallRoster(joinAck as never);
    const participants: any[] = roster?.kind === 'roster' ? roster.participants : [];

    const manager: any = voip.manager;
    manager.joinableCalls.calls.set(callId, {
      callId,
      callCreator,
      groupJid: groupInfo.attrs['group-jid'] ?? null,
      cause: 'link',
      mediaType: 'video',
      voipSettings: undefined,
      relayData: relay,
      relayTransactionId: Number(groupInfo.attrs['transaction-id'] ?? 0) || null,
      participants,
      rosterTransactionId: Number(groupInfo.attrs['transaction-id'] ?? 0) || null,
    });

    // Brief wait for a relay-bearing group_update, then attach media.
    const relayDeadline = Date.now() + 3000;
    while (Date.now() < relayDeadline) {
      const entry: any = manager.joinableCalls.calls.get(callId);
      if (entry?.relayData?.endpoints?.length > 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    try {
      await voip.joinCall(callId);
      await voip.setVideoEnabled(callId, true);
      try {
        voip.setExternalAudioMode(callId, true);
      } catch {
        // optional
      }
    } catch (err: unknown) {
      return { error: `Could not attach media to the call: ${err instanceof Error ? err.message : String(err)}` };
    }

    const state: LinkStreamState = {
      groupJid: params.groupJid,
      callId,
      videoProc: null,
      audioProc: null,
      silenceTimer: null,
      stopRequested: false,
    };
    linkStreams.set(params.groupJid, state);
    void runLinkStream(params.client, state, track, profile);
    return { link: linkUrl, track };
  }

  /** Stops the group's call-link video stream, if any. */
  static async stopVideoLink(client: ZapoClientAdapter, groupJid: string): Promise<boolean> {
    const state = linkStreams.get(groupJid);
    if (!state) return false;
    state.stopRequested = true;
    if (state.silenceTimer) clearInterval(state.silenceTimer);
    if (state.videoProc && !state.videoProc.killed) state.videoProc.kill('SIGKILL');
    if (state.audioProc && !state.audioProc.killed) state.audioProc.kill('SIGKILL');
    linkStreams.delete(groupJid);
    const voip: any = client.voip;
    await voip?.leaveCall?.(state.callId).catch(() => undefined);
    return true;
  }

  static async stop(client: ZapoClientAdapter, groupJid: string): Promise<boolean> {
    const state = musicQueueManager.get(groupJid);
    if (!state) return false;
    state.stopRequested = true;
    musicQueueManager.resetPlayback(state);
    if (state.callIds.size > 0 && client.voip) {
      for (const cid of Array.from(state.callIds.keys())) {
        await client.voip.leaveCall(cid).catch(() => null);
      }
      state.callIds.clear();
      state.callId = null;
      state.callActive = false;
    }
    return true;
  }
}
/**
 * Live TV probe: streams a live HLS/URL input into a WhatsApp call link.
 *
 * Same join flow as scripts/video-link-probe.ts (raw link_join + seeded
 * voip joinable entry), but the source is a live stream: ONE ffmpeg process
 * decodes it once and emits video (H.264 Annex-B, pipe:1) and audio
 * (16kHz float32le, pipe:2) from the same clock, so A/V cannot drift.
 * If the source drops, ffmpeg is respawned automatically after 2s.
 *
 * Encoders start only when the call goes active (a peer joined via the
 * link), so both streams begin at content t=0 together.
 *
 * Run with: node --env-file=.env scripts/live-tv-probe.ts <streamUrl>
 * Stop with Ctrl+C. Open the printed link on another WhatsApp device to watch.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { ConsoleLogger, WaClient, createStore } from 'zapo-js';
import { createPostgresStore } from '@zapo-js/store-postgres';
import { voipPlugin } from '@zapo-js/voip';
import { pgConnectionOptions } from '../src/adapters/postgres/client.ts';
import {
  CAPABILITY_VIDEO_OFFER,
  createCallLink,
  parseCallLink,
} from '../src/features/music/callLink.ts';
import { AnnexBSplitter } from '../src/features/music/videoFeed.ts';
import type { LowLevelLike, MusicClient, RawNode } from '../src/commands/compat.ts';
import { parseRelayFromAck } from '../node_modules/@zapo-js/voip/dist/relay/relay-ack.js';
import { readGroupCallRoster } from '../node_modules/@zapo-js/voip/dist/signaling/group-info.js';

const SESSION_ID = 'music-vc-bot';
const TABLE_PREFIX = 'zapo_music_';
const SOURCE = process.argv[2] as string;
if (!SOURCE) {
  console.error('usage: node --env-file=.env scripts/live-tv-probe.ts <streamUrl>');
  process.exit(2);
}

function hexId(): string {
  return randomBytes(16).toString('hex').toUpperCase();
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  const databaseSsl = process.env.DATABASE_SSL === 'true' || process.env.DATABASE_SSL === '1';

  const pool = new pg.Pool(pgConnectionOptions(databaseUrl, databaseSsl));
  const logger = new ConsoleLogger((process.env.ZAPO_LOG_LEVEL ?? 'warn') as 'warn');
  const store = createPostgresStore({ pool, tablePrefix: TABLE_PREFIX, logger });
  const waStore = createStore({
    backends: { pg: store },
    providers: {
      auth: 'pg', signal: 'pg', preKey: 'pg', session: 'pg', identity: 'pg',
      senderKey: 'pg', appState: 'pg', privacyToken: 'pg',
      messages: 'memory', threads: 'memory', contacts: 'memory',
    },
  });

  const client = new WaClient(
    {
      store: waStore,
      sessionId: SESSION_ID,
      connectTimeoutMs: 20000,
      nodeQueryTimeoutMs: 30000,
      requireFullSync: false,
      history: { enabled: false },
      plugins: [voipPlugin({ maxConcurrentCalls: 1 })],
    },
    logger
  );

  client.lowlevel.registerIncomingStanzaFilter((node: any) => {
    if (node.tag === 'call' || node.tag === 'ack') {
      const inner: any = Array.isArray(node.content) ? node.content[0] : null;
      const kids =
        inner && Array.isArray(inner.content)
          ? inner.content.map((c: any) => c.tag).join(',')
          : '-';
      console.log(
        '[in] ' + node.tag +
          ' type=' + (node.attrs?.type ?? '-') +
          ' inner=' + (inner?.tag ?? '-') +
          ' call-id=' + (inner?.attrs?.['call-id'] ?? '-') +
          ' children=' + kids
      );
    }
    return false;
  });

  const opened = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timeout')), 45000);
    client.on('connection', (event) => {
      if (event.status === 'open') {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  let liveProc: ReturnType<typeof spawn> | null = null;
  let stopping = false;
  let silenceTimer: NodeJS.Timeout | null = null;
  let statsTimer: NodeJS.Timeout | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let callId = '';
  const voip: any = () => (client as any).voip;

  const cleanup = async (): Promise<void> => {
    stopping = true;
    if (silenceTimer) clearInterval(silenceTimer);
    if (statsTimer) clearInterval(statsTimer);
    if (restartTimer) clearTimeout(restartTimer);
    if (liveProc && !liveProc.killed) liveProc.kill('SIGKILL');
    if (callId && voip()) await voip().leaveCall(callId).catch(() => undefined);
    await client.disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  };

  try {
    await client.connect();
    await opened;
    console.log('connected as ' + (client.getCredentials()?.meJid ?? 'unknown'));

    const lowlevel: LowLevelLike = {
      query: (node: RawNode, timeoutMs?: number) =>
        client.lowlevel.query(node as never, timeoutMs) as unknown as Promise<RawNode>,
      sendNode: (node: RawNode) => client.lowlevel.sendNode(node as never),
    };
    const facade = { lowlevel } as unknown as MusicClient;

    const link = await createCallLink(facade, 'video', 20000);
    console.log('LINK: ' + link.url);

    const parsed = parseCallLink(link.url);
    if (!parsed) throw new Error('created link did not parse');
    const joinAck: any = await lowlevel.query(
      {
        tag: 'call',
        attrs: { id: hexId(), to: ':0@call' },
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
    const ackChildren: any[] = Array.isArray(joinAck.content) ? joinAck.content : [];
    console.log('join ack children: ' + ackChildren.map((c: any) => c.tag).join(','));
    const groupInfo: any = ackChildren.find((c: any) => c.tag === 'group_info');
    if (!groupInfo) throw new Error('join ack has no group_info (waiting room?)');
    callId = groupInfo.attrs['call-id'] ?? '';
    const callCreator = groupInfo.attrs['call-creator'] ?? '';
    console.log('joined signaling: callId=' + callId + ' creator=' + callCreator);

    const relay: any = parseRelayFromAck(joinAck);
    const roster: any = readGroupCallRoster(joinAck);
    const participants: any[] = roster?.kind === 'roster' ? roster.participants : [];

    if (!voip()) throw new Error('voip coordinator unavailable');
    const manager: any = voip().manager;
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

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const entry: any = manager.joinableCalls.calls.get(callId);
      if (entry?.relayData?.endpoints?.length > 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    await voip().joinCall(callId);
    console.log('voip.joinCall attached media');
    await voip().setVideoEnabled(callId, true);
    try {
      voip().setExternalAudioMode(callId, true);
    } catch {
      // optional
    }

    // Silence keeper until the live encoder produces audio.
    let audioStarted = false;
    let ring = Buffer.allocUnsafe(262144);
    let ringLen = 0;
    let audioFrames = 0;
    const silence = new Float32Array(320);
    silenceTimer = setInterval(() => {
      if (audioStarted) return;
      try {
        voip().feedLiveAudio(callId, silence);
      } catch {
        // call may have ended
      }
    }, 20);

    console.log('waiting for call to become active (peer joins via link)...');
    const activeDeadline = Date.now() + 10 * 60_000;
    while (Date.now() < activeDeadline) {
      const st: any = voip().getCall(callId);
      const state: string | undefined = st?.stateData?.state ?? st?.state;
      if (state === 'active') break;
      if (!st || state === 'ended') throw new Error('call ended before activation: ' + state);
      await new Promise((r) => setTimeout(r, 250));
    }
    console.log('[sync] call active - starting live encoder');

    const { pauseMs } = voip().getFeedWatermarksMs();
    const samples = new Float32Array(320);
    let drainChain: Promise<void> = Promise.resolve();
    const drain = async (): Promise<void> => {
      while (ringLen >= 1280) {
        try {
          let bufferedMs = voip().getLiveBufferMs(callId);
          while (bufferedMs > pauseMs) {
            await new Promise((r) => setTimeout(r, 10));
            bufferedMs = voip().getLiveBufferMs(callId);
          }
        } catch {
          return;
        }
        for (let i = 0; i < 320; i += 1) samples[i] = ring.readFloatLE(i * 4);
        ring.copy(ring, 0, 1280, ringLen);
        ringLen -= 1280;
        try {
          voip().feedLiveAudio(callId, samples);
          audioFrames += 1;
        } catch {
          return;
        }
      }
    };

    const startedAtUs = Date.now() * 1000;
    let frames = 0;
    let packets = 0;
    let firstSentLogged = false;
    const splitter = new AnnexBSplitter();

    const startLive = (): void => {
      if (stopping) return;
      audioStarted = true;
      const proc: any = spawn(
        'ffmpeg',
        [
          '-v', 'error',
          '-rw_timeout', '15000000',
          '-i', SOURCE,
          '-map', '0:v:0',
          '-vf', 'scale=854:480:force_original_aspect_ratio=decrease,pad=854:480,setsar=1,fps=24',
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-pix_fmt', 'yuv420p',
          '-g', '24',
          '-keyint_min', '24',
          '-sc_threshold', '0',
          '-x264-params', 'aud=1',
          '-f', 'h264', 'pipe:1',
          '-map', '0:a:0',
          '-vn', '-ac', '1', '-ar', '16000',
          '-f', 'f32le', 'pipe:2',
        ],
        { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] }
      );
      liveProc = proc;
      proc.stderr?.on('data', () => undefined);

      proc.stdout?.on('data', (chunk: Buffer) => {
        for (const unit of splitter.push(chunk)) {
          const tsUs = Date.now() * 1000 - startedAtUs;
          try {
            const sent: number = voip().feedLiveVideo(callId, unit, tsUs) ?? 0;
            packets += sent;
            if (sent > 0 && !firstSentLogged) {
              firstSentLogged = true;
              console.log('[video] first frame on wire: ' + sent + ' packets');
            }
          } catch (err: any) {
            console.warn('[video] feed failed: ' + err.message);
            return;
          }
          frames += 1;
          if (frames % 48 === 0) {
            try {
              voip().requestVideoKeyFrame?.(callId);
            } catch {
              // ignore
            }
          }
        }
      });

      const audioStream: any = (proc.stdio as any[])?.[3];
      audioStream?.on('data', (chunk: Buffer) => {
        if (ringLen + chunk.length > ring.length) {
          const grown = Buffer.allocUnsafe(Math.max(ring.length * 2, ringLen + chunk.length));
          ring.copy(grown, 0, 0, ringLen);
          ring = grown;
        }
        chunk.copy(ring, ringLen);
        ringLen += chunk.length;
        drainChain = drainChain.then(drain, drain);
      });

      proc.on('error', (err: Error) => console.warn('[live] ffmpeg error: ' + err.message));
      proc.on('close', (code: number | null) => {
        console.log('[live] ffmpeg exited code=' + code + ' - restarting in 2s');
        if (!stopping) restartTimer = setTimeout(startLive, 2000);
      });
    };
    startLive();

    statsTimer = setInterval(() => {
      const st: any = voip().getCall(callId);
      let audioBufMs = -1;
      try {
        audioBufMs = voip().getLiveBufferMs(callId);
      } catch {
        // call gone
      }
      console.log(
        '[stats] frames=' + frames + ' packets=' + packets +
          ' state=' + (st?.stateData?.state ?? st?.state ?? 'gone') +
          ' audioFrames=' + audioFrames + ' audioBufMs=' + audioBufMs +
          ' ring=' + ringLen
      );
    }, 5000);

    console.log('STREAMING LIVE ' + SOURCE + ' - Ctrl+C to stop.');
    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });
  } finally {
    await cleanup();
    console.log('stopped');
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error('probe failed: ' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
);

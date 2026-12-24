/**
 * Live probe for the call-link implementation in src/features/music/callLink.ts.
 * Connects with the stored Postgres session, then creates a video call link,
 * previews it, and joins it (signaling only - no media attach, no messages
 * sent to any chat). Prints the resulting link and join state.
 *
 * Run with: node --env-file=.env scripts/call-link-probe.ts
 */
import pg from 'pg';
import { ConsoleLogger, WaClient, createStore } from 'zapo-js';
import { createPostgresStore } from '@zapo-js/store-postgres';
import { voipPlugin } from '@zapo-js/voip';
import { pgConnectionOptions } from '../src/adapters/postgres/client.ts';
import {
  createCallLink,
  joinCallLink,
  previewCallLink,
} from '../src/features/music/callLink.ts';
import type { LowLevelLike, MusicClient, RawNode } from '../src/commands/compat.ts';

const SESSION_ID = 'music-vc-bot';
const TABLE_PREFIX = 'zapo_music_';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  const databaseSsl = process.env.DATABASE_SSL === 'true' || process.env.DATABASE_SSL === '1';

  const pool = new pg.Pool(pgConnectionOptions(databaseUrl, databaseSsl));
  const logger = new ConsoleLogger('warn');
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

  const opened = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timeout')), 45000);
    client.on('connection', (event) => {
      if (event.status === 'open') {
        clearTimeout(timer);
        resolve();
      }
    });
  });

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
    console.log('created video link: ' + link.url);

    const preview = await previewCallLink(facade, link.url, 20000);
    console.log(
      'preview: media=' + preview.media +
        ' creator=' + (preview.creator || 'unknown') +
        ' waitingRoom=' + preview.waitingRoomEnabled +
        ' admin=' + preview.isAdmin
    );

    const joined = await joinCallLink(facade, link.url, { video: true, timeoutMs: 20000 });
    if (joined.status === 'waiting') {
      console.log('join: WAITING callId=' + joined.callId + ' creator=' + joined.callCreator);
    } else {
      console.log(
        'join: ADMITTED callId=' + joined.callId +
          ' creator=' + joined.callCreator +
          ' media=' + joined.media +
          ' participants=' + joined.participants.length
      );
    }
  } finally {
    await client.disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error('probe failed: ' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
);

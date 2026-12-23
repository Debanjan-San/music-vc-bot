import pg from 'pg';
import { ConsoleLogger, WaClient, createStore, unwrapMessage } from 'zapo-js';
import type { WaIncomingMessageEvent } from 'zapo-js';
import { createPostgresStore } from '@zapo-js/store-postgres';
import { voipPlugin } from '@zapo-js/voip';
import type { Logger } from '../../shared/logger.ts';
import { pgConnectionOptions } from '../postgres/client.ts';
import { createMusicClient } from './musicClient.ts';
import type { MusicClient } from '../../commands/compat.ts';
import type {
  AudioSendOptions,
  IncomingMessage,
  PairingCode,
  WhatsAppConnectionHandlers,
  WhatsAppPort,
  WhatsAppStatus,
} from '../../ports/whatsapp.ts';

const SESSION_ID = 'music-vc-bot';
const TABLE_PREFIX = 'zapo_music_';
const PAIRING_CODE_TTL_MS = 5 * 60_000;
const PAIRING_READY_TIMEOUT_MS = 30_000;

export interface ZapoAdapterOptions {
  readonly databaseUrl: string;
  readonly databaseSsl: boolean;
  readonly maxConcurrentCalls: number;
  readonly logger: Logger;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ZapoLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

function zapoLogLevel(): ZapoLogLevel {
  switch (process.env.ZAPO_LOG_LEVEL) {
    case 'trace':
    case 'debug':
    case 'info':
    case 'warn':
    case 'error':
      return process.env.ZAPO_LOG_LEVEL;
    default:
      return 'warn';
  }
}

/**
 * Real WhatsApp adapter: zapo-js over the Postgres-backed store,
 * history sync disabled, VoIP plugin enabled.
 */
export class ZapoWhatsAppAdapter implements WhatsAppPort {
  readonly #options: ZapoAdapterOptions;
  #client: WaClient | null = null;
  #store: ReturnType<typeof createPostgresStore> | null = null;
  #cleanup: { stop(): void } | null = null;
  #pool: pg.Pool | null = null;
  #handlers: WhatsAppConnectionHandlers | null = null;
  #status: WhatsAppStatus = { connected: false, paired: false, meJid: null };
  #stopped = false;
  #connecting = false;
  #generation = 0;
  #reconnectAttempts = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pairingReady: Promise<void> | null = null;
  #resolvePairingReady: (() => void) | null = null;

  constructor(options: ZapoAdapterOptions) {
    this.#options = options;
  }

  async connect(handlers: WhatsAppConnectionHandlers): Promise<void> {
    this.#handlers = handlers;
    this.#stopped = false;
    const client = await this.#ensureClient();
    void this.#connectLoop(client);
  }

  async #ensureClient(): Promise<WaClient> {
    if (this.#client) return this.#client;

    const pool = this.#pool ?? new pg.Pool({
      ...pgConnectionOptions(this.#options.databaseUrl, this.#options.databaseSsl),
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
    });
    this.#pool = pool;
    const zapoLogger = new ConsoleLogger(zapoLogLevel());
    const store = createPostgresStore({
      pool,
      tablePrefix: TABLE_PREFIX,
      logger: zapoLogger,
    });
    const waStore = createStore({
      backends: { pg: store },
      providers: {
        auth: 'pg',
        signal: 'pg',
        preKey: 'pg',
        session: 'pg',
        identity: 'pg',
        senderKey: 'pg',
        appState: 'pg',
        privacyToken: 'pg',
        messages: 'memory',
        threads: 'memory',
        contacts: 'memory',
      },
      cacheLayer: {
        session: true,
        identity: true,
        senderKey: true,
        privacyToken: true,
        ttlMs: {
          sessionMs: 30 * 60_000,
          identityMs: 30 * 60_000,
          senderKeyMs: 30 * 60_000,
          privacyTokenMs: 30 * 60_000,
        },
      },
    });

    const client = new WaClient(
      {
        store: waStore,
        sessionId: SESSION_ID,
        connectTimeoutMs: 15_000,
        nodeQueryTimeoutMs: 30_000,
        requireFullSync: false,
        // No history sync: this bot only needs live messages.
        history: { enabled: false },
        plugins: [voipPlugin({ maxConcurrentCalls: this.#options.maxConcurrentCalls })],
      },
      zapoLogger
    );

    this.#attach(client);
    this.#resetPairingReady();
    this.#client = client;
    this.#store = store;
    this.#cleanup = store.startCleanup(SESSION_ID);
    return client;
  }

  #attach(client: WaClient): void {
    client.on('connection', (event) => {
      if (event.status === 'open') {
        this.#connecting = false;
        this.#reconnectAttempts = 0;
        const credentials = client.getCredentials();
        this.#status = {
          connected: true,
          paired: credentials !== null,
          meJid: credentials?.meJid ?? null,
        };
        this.#options.logger.info('WhatsApp connected', { meJid: this.#status.meJid });
        return;
      }

      this.#status = { ...this.#status, connected: false };
      this.#connecting = false;
      this.#options.logger.warn('WhatsApp connection closed', {
        reason: event.reason,
        logout: event.isLogout,
      });
      void Promise.resolve(this.#handlers?.onDisconnect(event.reason)).catch((error: unknown) => {
        this.#options.logger.error('onDisconnect handler failed', { err: errorMessage(error) });
      });
      if (event.isLogout) {
        this.#stopped = true;
        return;
      }
      this.#resetPairingReady();
      this.#scheduleReconnect();
    });

    client.on('auth_pairing_code', ({ code }) => {
      this.#markPairingReady();
      void Promise.resolve(
        this.#handlers?.onPairingCode({
          code,
          expiresAt: Date.now() + PAIRING_CODE_TTL_MS,
        })
      ).catch((error: unknown) => {
        this.#options.logger.error('onPairingCode handler failed', { err: errorMessage(error) });
      });
    });

    client.on('auth_pairing_required', ({ forceManual }) => {
      this.#options.logger.info('WhatsApp pairing required', { forceManual });
      this.#markPairingReady();
    });

    client.on('auth_qr', () => {
      this.#options.logger.debug('WhatsApp QR ready');
      this.#markPairingReady();
    });

    client.on('auth_paired', ({ credentials }) => {
      this.#status = {
        connected: this.#status.connected,
        paired: true,
        meJid: credentials.meJid ?? this.#status.meJid,
      };
      void Promise.resolve(this.#handlers?.onPaired()).catch((error: unknown) => {
        this.#options.logger.error('onPaired handler failed', { err: errorMessage(error) });
      });
    });

    client.on('message', (event) => {
      const key = event.key;
      if (key.fromMe) return;
      const inner = event.message ? unwrapMessage(event.message) : null;
      const text = inner?.conversation ?? inner?.extendedTextMessage?.text ?? '';
      const selection =
        inner?.listResponseMessage?.singleSelectReply?.selectedRowId ??
        inner?.buttonsResponseMessage?.selectedButtonId ??
        inner?.templateButtonReplyMessage?.selectedId ??
        undefined;
      if (!text && !selection) return;
      const chatJid = key.remoteJid ?? '';
      const message: IncomingMessage = {
        id: key.id ?? '',
        chatJid,
        senderJid: key.participant ?? chatJid,
        ...(key.participantAlt ? { senderAltJid: key.participantAlt } : {}),
        ...(event.pushName ? { senderName: event.pushName } : {}),
        ...(selection ? { selection } : {}),
        text,
        isGroup: key.isGroup,
        mentionedMe: false,
        quote: event,
      };
      void Promise.resolve(this.#handlers?.onMessage(message)).catch((error: unknown) => {
        this.#options.logger.error('onMessage handler failed', { err: errorMessage(error) });
      });
    });
  }

  async #connectLoop(client: WaClient): Promise<void> {
    if (this.#connecting || this.#stopped) return;
    const generation = this.#generation;
    this.#connecting = true;
    this.#options.logger.info('connecting WhatsApp');
    try {
      // Resolves after pairing for a fresh session, so it runs in the
      // background: the website must stay up to show the pair code.
      await client.connect();
      if (generation === this.#generation) this.#connecting = false;
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#connecting = false;
      this.#options.logger.warn('WhatsApp connect failed', { err: errorMessage(error) });
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#reconnectTimer) return;
    const attempt = Math.min(this.#reconnectAttempts, 8);
    this.#reconnectAttempts += 1;
    const delay = Math.min(60_000, 2_000 * 2 ** attempt);
    this.#options.logger.info('WhatsApp reconnect scheduled', { delayMs: delay });
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      const client = this.#client;
      if (client) void this.#connectLoop(client);
    }, delay);
    this.#reconnectTimer.unref?.();
  }

  #resetPairingReady(): void {
    this.#pairingReady = new Promise<void>((resolve) => {
      this.#resolvePairingReady = resolve;
    });
  }

  #markPairingReady(): void {
    this.#resolvePairingReady?.();
    this.#resolvePairingReady = null;
  }

  async requestPairingCode(phone: string): Promise<PairingCode> {
    const client = await this.#ensureClient();
    if (!this.#pairingReady) this.#resetPairingReady();
    const ready = this.#pairingReady;
    await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('pairing handshake is not ready yet, retry shortly'));
        }, PAIRING_READY_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    const code = await client.auth.requestPairingCode(phone);
    return { code, expiresAt: Date.now() + PAIRING_CODE_TTL_MS };
  }

  async sendText(jid: string, text: string, quote?: unknown): Promise<void> {
    const client = await this.#ensureClient();
    const quoted =
      quote !== null && typeof quote === 'object' && 'key' in quote
        ? (quote as WaIncomingMessageEvent)
        : undefined;
    await client.message.send(
      jid,
      { type: 'text', text },
      quoted ? { quote: quoted } : undefined
    );
  }

  async sendAudio(jid: string, audio: Uint8Array, options: AudioSendOptions): Promise<void> {
    const client = await this.#ensureClient();
    const quoted =
      options.quote !== null && options.quote !== undefined && typeof options.quote === 'object' && 'key' in options.quote
        ? (options.quote as WaIncomingMessageEvent)
        : undefined;
    await client.message.send(
      jid,
      {
        type: 'audio',
        media: audio,
        mimetype: options.mimetype,
        ...(options.seconds !== undefined ? { seconds: options.seconds } : {}),
      },
      quoted ? { quote: quoted } : undefined
    );
  }

  status(): WhatsAppStatus {
    return this.#status;
  }

  /** Music engine facade over the current zapo client. */
  musicClient(): MusicClient {
    return createMusicClient({
      getClient: () => this.#client,
      isConnected: () => this.#status.connected,
      sendText: (jid, text, quote) => this.sendText(jid, text, quote),
      sendAudio: (jid, audio, options) => this.sendAudio(jid, audio, options),
    });
  }

  /**
   * Logs out, wipes the stored credentials and starts a fresh unpaired client.
   * The website triggers this through a setting flag handled by the worker.
   */
  async resetSession(): Promise<void> {
    this.#options.logger.warn('resetting the WhatsApp session');
    this.#generation += 1;
    this.#stopped = true;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#cleanup?.stop();
    this.#cleanup = null;

    const client = this.#client;
    this.#client = null;
    this.#store = null;
    this.#status = { connected: false, paired: false, meJid: null };
    this.#pairingReady = null;
    this.#resolvePairingReady = null;

    if (client) {
      // logout() unlinks the companion and clears the persisted auth state.
      await client.logout().catch((error: unknown) => {
        this.#options.logger.warn('logout failed during reset', { err: errorMessage(error) });
      });
    }
    // The pool is kept: the old client's timers may still reference it and
    // ending it here produced a stream of "pool after end" errors.
    this.#stopped = false;
    this.#connecting = false;
    this.#reconnectAttempts = 0;
    const fresh = await this.#ensureClient();
    void this.#connectLoop(fresh);
  }

  async disconnect(): Promise<void> {
    this.#stopped = true;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#cleanup?.stop();
    this.#cleanup = null;
    await this.#client?.disconnect().catch(() => undefined);
    await this.#store?.destroy().catch(() => undefined);
    if (this.#pool) {
      await this.#pool.end().catch(() => undefined);
      this.#pool = null;
    }
    this.#client = null;
    this.#store = null;
    this.#status = { connected: false, paired: false, meJid: null };
  }
}

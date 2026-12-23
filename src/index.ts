import { openRepositories } from './adapters/index.ts';
import { YouTubeCookieFile } from './features/download/cookieFile.ts';
import { ZapoWhatsAppAdapter } from './adapters/zapo/adapter.ts';
import { createDefaultCommandRegistry } from './commands/index.ts';
import { registerMusicCommands } from './commands/music/index.ts';
import { dispatchMessage } from './bot/dispatch.ts';
import { BotWorker } from './bot/worker.ts';
import { loadConfig } from './config.ts';
import { PairingBroker, PairingService } from './core/pairing/broker.ts';
import { systemClock } from './shared/clock.ts';
import { shortId } from './shared/ids.ts';
import { createLogger } from './shared/logger.ts';
import { YoutubeCookieService } from './web/cookieService.ts';
import { startWebServer } from './web/server.ts';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = createLogger(config.logLevel, { service: 'music-vc-bot' });
  const clock = systemClock;
  const startedAt = clock.now();

  const repos = await openRepositories({
    databaseUrl: config.databaseUrl,
    databaseSsl: config.databaseSsl,
    logger,
  });

  const pairingService = new PairingService({ repo: repos.pairing, clock });
  const whatsapp = config.databaseUrl
    ? new ZapoWhatsAppAdapter({
        databaseUrl: config.databaseUrl,
        databaseSsl: config.databaseSsl,
        maxConcurrentCalls: config.maxConcurrentCalls,
        logger,
      })
    : null;
  const broker = new PairingBroker({
    repo: repos.pairing,
    transport: whatsapp ?? {
      requestPairingCode: async () => {
        throw new Error('WhatsApp adapter is not configured (DATABASE_URL is required)');
      },
    },
    clock,
    logger,
  });
  const cookieService = new YoutubeCookieService({
    settings: repos.settings,
    keyRing: config.keyRing,
    clock,
  });
  const cookieFile =
    config.appMode === 'web'
      ? null
      : new YouTubeCookieFile({ source: cookieService, clock });

  let worker: BotWorker | null = null;
  if (config.appMode !== 'web' && !whatsapp) {
    logger.warn('bot worker needs DATABASE_URL, skipping it (website only)');
  }
  if (config.appMode !== 'web' && whatsapp) {
    if (cookieFile) {
      await cookieFile.refresh().catch((error: unknown) => {
        logger.warn('could not prepare the YouTube cookie file', {
          err: error instanceof Error ? error.message : String(error),
        });
      });
      const cookieTimer = setInterval(() => {
        void cookieFile.refresh().catch(() => undefined);
      }, 10 * 60_000);
      cookieTimer.unref();
    }
    const musicClient = whatsapp.musicClient();
    const runtime = { client: musicClient, prefix: config.commandPrefix };
    const registry = createDefaultCommandRegistry(runtime);
    registerMusicCommands(registry, runtime);

    worker = new BotWorker({
      instanceId: shortId(6),
      whatsapp,
      lease: repos.lease,
      settings: repos.settings,
      broker,
      clock,
      logger,
      onMessage: async (message) => {
        await dispatchMessage(
          {
            registry,
            prefix: config.commandPrefix,
            sendText: (jid, text, quote) => whatsapp.sendText(jid, text, quote),
          },
          message
        );
      },
      onLeaseLost: () => {
        logger.error('another instance owns the bot lease, exiting for a clean restart');
        setImmediate(() => process.exit(1));
      },
    });

    const result = await worker.start();
    if (result.status === 'lease-held') {
      logger.warn('another instance holds the bot lease', { until: result.until });
      worker = null;
    }
  }

  const web =
    config.appMode === 'bot'
      ? null
      : await startWebServer(
          {
            pairingService,
            cookieService,
            settings: repos.settings,
            clock,
            logger,
            startedAt,
            ...(cookieFile
              ? { onCookieChanged: () => cookieFile.refresh(true).then(() => undefined) }
              : {}),
          },
          config.port
        ).catch(async (error: unknown) => {
          await worker?.stop();
          throw error;
        });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('shutting down', { signal });
    await worker?.stop();
    await web?.close();
    await repos.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  logger.info('music-vc-bot started', {
    mode: config.appMode,
    web: web !== null,
    bot: worker !== null,
  });
}

await main();

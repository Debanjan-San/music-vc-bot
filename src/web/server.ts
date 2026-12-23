import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpError } from './router.ts';
import { buildRouter } from './routes.ts';
import type { WebDeps } from './routes.ts';
import { sendHtml, sendJson } from './http.ts';
import { errorPage, notFoundPage } from './pages.ts';

export function createWebServer(deps: WebDeps): Server {
  const router = buildRouter(deps);
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const isApi = url.pathname.startsWith('/api/');
      try {
        const match = router.match(req.method ?? 'GET', url.pathname);
        if (!match) {
          if (isApi) sendJson(res, 404, { error: 'not found' });
          else sendHtml(res, 404, notFoundPage());
          return;
        }
        await match.handler({ req, res, url, params: match.params });
      } catch (error) {
        if (error instanceof HttpError) {
          if (isApi) sendJson(res, error.status, { error: error.message });
          else sendHtml(res, error.status, errorPage(error.status, error.message));
          return;
        }
        deps.logger.error('web request failed', {
          err: error instanceof Error ? error.message : String(error),
          path: url.pathname,
        });
        if (!res.headersSent) {
          if (isApi) sendJson(res, 500, { error: 'internal error' });
          else sendHtml(res, 500, errorPage(500, 'internal error'));
        } else {
          res.end();
        }
      }
    })();
  });
  return server;
}

export interface RunningWebServer {
  readonly server: Server;
  readonly port: number;
  close(): Promise<void>;
}

export async function startWebServer(
  deps: WebDeps,
  port: number,
  host = '0.0.0.0'
): Promise<RunningWebServer> {
  const server = createWebServer(deps);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo | null;
  const actualPort = address?.port ?? port;
  deps.logger.info('pairing website listening', { port: actualPort, host });
  return {
    server,
    port: actualPort,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

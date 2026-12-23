import type { IncomingMessage, ServerResponse } from 'node:http';

export interface RouteContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly params: Readonly<Record<string, string>>;
}

export type RouteHandler = (context: RouteContext) => Promise<void>;

interface RouteEntry {
  readonly method: string;
  readonly segments: readonly string[];
  readonly handler: RouteHandler;
}

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}

function splitPath(pathname: string): string[] {
  const trimmed = pathname.replace(/\/+$/, '');
  if (!trimmed) return [];
  return trimmed.split('/').filter(Boolean).map(decodeURIComponent);
}

export class Router {
  readonly #routes: RouteEntry[] = [];

  get(pattern: string, handler: RouteHandler): this {
    return this.#add('GET', pattern, handler);
  }

  post(pattern: string, handler: RouteHandler): this {
    return this.#add('POST', pattern, handler);
  }

  delete(pattern: string, handler: RouteHandler): this {
    return this.#add('DELETE', pattern, handler);
  }

  #add(method: string, pattern: string, handler: RouteHandler): this {
    this.#routes.push({ method, segments: splitPath(pattern), handler });
    return this;
  }

  match(
    method: string,
    pathname: string
  ): { handler: RouteHandler; params: Record<string, string> } | null {
    const segments = splitPath(pathname);
    for (const route of this.#routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== segments.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < route.segments.length; i += 1) {
        const pattern = route.segments[i];
        const actual = segments[i];
        if (pattern === undefined || actual === undefined) {
          matched = false;
          break;
        }
        if (pattern.startsWith(':')) {
          params[pattern.slice(1)] = actual;
        } else if (pattern !== actual) {
          matched = false;
          break;
        }
      }
      if (matched) return { handler: route.handler, params };
    }
    return null;
  }
}

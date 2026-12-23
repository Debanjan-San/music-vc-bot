export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/** Hard ceiling for downloaded media; legitimate bot images are far below this. */
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

interface FetchImageOptions {
  readonly timeoutMs?: number;
  readonly referer?: string;
  readonly retryDelayMs?: number;
}

/**
 * Fetches with a hard timeout, the one timeout implementation.
 * An explicit `init.signal` is COMBINED with the timeout (either aborts).
 * Note: timeout aborts surface as `TimeoutError`, caller aborts as
 * `AbortError`. Check both names when translating errors.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  return fetch(url, { ...init, signal });
}

/** Fetches JSON with a timeout. One implementation for every feature. */
export async function fetchJsonWithTimeout<T = unknown>(url: string, timeoutMs = 10_000): Promise<T> {
  const res = await fetchWithTimeout(
    url,
    {
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'application/json, text/plain, */*' },
    },
    timeoutMs
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return (await res.json()) as T;
}

/** Downloads a remote image with timeout, optional Referer and one retry. */
export async function fetchImageBufferWithTimeout(
  url: string,
  options: number | FetchImageOptions = {}
): Promise<{ buffer: Buffer; mimeType: string }> {
  const opts: FetchImageOptions = typeof options === 'number' ? { timeoutMs: options } : options;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retryDelayMs = opts.retryDelayMs ?? 400;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            ...(opts.referer ? { Referer: opts.referer } : {}),
            Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          },
        },
        timeoutMs
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > MAX_IMAGE_BYTES) {
        throw new Error(`Image exceeds 50MB limit (${contentLength} bytes)`);
      }
      const mimeType = res.headers.get('content-type') || 'image/jpeg';
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.byteLength > MAX_IMAGE_BYTES) {
        throw new Error(`Image exceeds 50MB limit (${buffer.byteLength} bytes)`);
      }
      return { buffer, mimeType };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Image exceeds')) throw err;
      lastError = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
  throw lastError;
}

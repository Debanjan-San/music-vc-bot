import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setYouTubeCookiePath } from './youtube.ts';
import type { Clock } from '../../shared/clock.ts';

export interface CookieSource {
  /** Decrypts the shared cookie from Postgres. Null when nothing is stored. */
  load(): Promise<string | null>;
}

export interface YouTubeCookieFileOptions {
  readonly source: CookieSource;
  readonly clock: Clock;
  readonly dir?: string;
  readonly ttlMs?: number;
  readonly fileName?: string;
}

/**
 * Bridges the encrypted shared YouTube cookie and the downloader.
 *
 * The downloader takes a file path. This class decrypts the cookie, writes it
 * with 0600 permissions, hands the path over, and refreshes it on a TTL so a
 * new upload is picked up without a restart. The plaintext only exists in this
 * private temp file and is never logged.
 */
export class YouTubeCookieFile {
  readonly #source: CookieSource;
  readonly #clock: Clock;
  readonly #dir: string;
  readonly #ttlMs: number;
  readonly #fileName: string;
  #path: string | null = null;
  #loadedAt = 0;
  #dirReady = false;

  constructor(options: YouTubeCookieFileOptions) {
    this.#source = options.source;
    this.#clock = options.clock;
    this.#dir = options.dir ?? join(tmpdir(), 'music-vc-bot');
    this.#ttlMs = options.ttlMs ?? 10 * 60_000;
    this.#fileName = options.fileName ?? 'youtube-cookies.txt';
  }

  get path(): string | null {
    return this.#path;
  }

  async refresh(force = false): Promise<string | null> {
    const now = this.#clock.now();
    if (!force && this.#path !== null && now - this.#loadedAt < this.#ttlMs) {
      return this.#path;
    }
    const cookie = await this.#source.load();
    if (!cookie || cookie.trim() === '') {
      await this.clear();
      return null;
    }
    if (!this.#dirReady) {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      this.#dirReady = true;
    }
    const path = join(this.#dir, this.#fileName);
    await writeFile(path, cookie, { mode: 0o600 });
    // writeFile does not change the mode of an existing file.
    await chmod(path, 0o600);
    this.#path = path;
    this.#loadedAt = now;
    setYouTubeCookiePath(path);
    return path;
  }

  async clear(): Promise<void> {
    if (this.#path !== null) {
      await rm(this.#path, { force: true });
      this.#path = null;
    }
    this.#loadedAt = 0;
    setYouTubeCookiePath(null);
  }
}

/**
 * Pure per-chat music queue. No I/O, no timers: the player service owns the
 * ffmpeg process and the VoIP feed, this owns ordering and limits.
 */

export interface Track {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly durationSec: number;
  readonly requestedBy: string;
}

export type LoopMode = 'off' | 'track' | 'queue';

export interface QueueLimits {
  readonly maxTracks: number;
  readonly maxTrackSeconds: number;
}

export type AddTrackResult =
  | { readonly ok: true; readonly position: number }
  | { readonly ok: false; readonly reason: 'queue-full' | 'too-long' | 'duplicate' };

export class MusicQueue {
  readonly #limits: QueueLimits;
  #tracks: Track[] = [];
  #index = -1;
  #loop: LoopMode = 'off';

  constructor(limits: QueueLimits) {
    this.#limits = limits;
  }

  get limits(): QueueLimits {
    return this.#limits;
  }

  get size(): number {
    return this.#tracks.length;
  }

  get loopMode(): LoopMode {
    return this.#loop;
  }

  setLoop(mode: LoopMode): void {
    this.#loop = mode;
  }

  current(): Track | null {
    return this.#tracks[this.#index] ?? null;
  }

  list(): readonly Track[] {
    return [...this.#tracks];
  }

  upcoming(): readonly Track[] {
    return this.#tracks.slice(this.#index + 1);
  }

  add(track: Track): AddTrackResult {
    if (track.durationSec > this.#limits.maxTrackSeconds) {
      return { ok: false, reason: 'too-long' };
    }
    if (this.#tracks.some((existing) => existing.url === track.url)) {
      return { ok: false, reason: 'duplicate' };
    }
    if (this.#tracks.length >= this.#limits.maxTracks) {
      return { ok: false, reason: 'queue-full' };
    }
    this.#tracks.push(track);
    if (this.#index < 0) this.#index = 0;
    return { ok: true, position: this.#tracks.length - 1 };
  }

  /** Called when a track finishes naturally: honours loop mode. */
  advance(): Track | null {
    if (this.#tracks.length === 0) return null;
    if (this.#loop === 'track' && this.#index >= 0) {
      return this.#tracks[this.#index] ?? null;
    }
    return this.#next();
  }

  /** Manual skip: always moves on, even in track loop mode. */
  skip(): Track | null {
    if (this.#tracks.length === 0) return null;
    return this.#next();
  }

  #next(): Track | null {
    const nextIndex = this.#index + 1;
    if (nextIndex < this.#tracks.length) {
      this.#index = nextIndex;
      return this.#tracks[this.#index] ?? null;
    }
    if (this.#loop === 'queue' && this.#tracks.length > 0) {
      this.#index = 0;
      return this.#tracks[0] ?? null;
    }
    this.clear();
    return null;
  }

  remove(id: string): boolean {
    const at = this.#tracks.findIndex((track) => track.id === id);
    if (at < 0) return false;
    this.#tracks.splice(at, 1);
    if (this.#tracks.length === 0) {
      this.#index = -1;
    } else if (at < this.#index) {
      this.#index -= 1;
    } else if (at === this.#index && this.#index >= this.#tracks.length) {
      this.#index = this.#tracks.length - 1;
    }
    return true;
  }

  clear(): void {
    this.#tracks = [];
    this.#index = -1;
  }

  /** Fisher-Yates over the whole list, current track included. */
  shuffle(random: () => number = Math.random): void {
    for (let i = this.#tracks.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      const a = this.#tracks[i];
      const b = this.#tracks[j];
      if (a === undefined || b === undefined) continue;
      this.#tracks[i] = b;
      this.#tracks[j] = a;
    }
    this.#index = this.#tracks.length > 0 ? 0 : -1;
  }
}

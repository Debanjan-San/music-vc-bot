/**
 * PCM pipeline constants and helpers for feeding WhatsApp group calls.
 *
 * The zapo VoIP feed takes Float32LE mono samples at 16 kHz in 20 ms frames
 * (320 samples). ffmpeg converts any source to that format, this module slices
 * the byte stream into frames and handles pacing math.
 */

export const VOIP_SAMPLE_RATE = 16_000;
export const VOIP_CHANNEL_COUNT = 1;
export const VOIP_FRAME_MS = 20;
export const VOIP_FRAME_SAMPLES = (VOIP_SAMPLE_RATE * VOIP_FRAME_MS) / 1000;
export const FLOAT32_BYTES = 4;
export const VOIP_FRAME_BYTES = VOIP_FRAME_SAMPLES * FLOAT32_BYTES;

/** ffmpeg args: decode to mono Float32LE at 16 kHz on stdout. */
export function ffmpegPcmArgs(input: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    input,
    '-vn',
    '-ac',
    String(VOIP_CHANNEL_COUNT),
    '-ar',
    String(VOIP_SAMPLE_RATE),
    '-f',
    'f32le',
    'pipe:1',
  ];
}

export function frameDurationMs(samples = VOIP_FRAME_SAMPLES): number {
  return (samples / VOIP_SAMPLE_RATE) * 1000;
}

export function durationMsForBytes(bytes: number): number {
  return (bytes / FLOAT32_BYTES / VOIP_SAMPLE_RATE) * 1000;
}

/** Clamps volume to 0.1x .. 2x, matching the player's safe range. */
export function clampVolume(percent: number): number {
  if (!Number.isFinite(percent)) return 1;
  return Math.max(0.1, Math.min(2, percent / 100));
}

export function applyVolume(frame: Float32Array, factor: number): void {
  for (let i = 0; i < frame.length; i += 1) {
    const sample = frame[i];
    if (sample !== undefined) frame[i] = sample * factor;
  }
}

/**
 * Accumulates arbitrary byte chunks and yields complete 320-sample frames.
 * The internal buffer only keeps a partial frame, so memory stays bounded.
 */
export class PcmFramer {
  readonly #frameBytes: number;
  #leftover: Buffer = Buffer.alloc(0);

  constructor(frameBytes = VOIP_FRAME_BYTES) {
    if (frameBytes <= 0 || frameBytes % FLOAT32_BYTES !== 0) {
      throw new Error('frameBytes must be a positive multiple of 4');
    }
    this.#frameBytes = frameBytes;
  }

  push(chunk: Buffer): Float32Array[] {
    if (chunk.length === 0) return [];
    const combined = Buffer.concat([this.#leftover, chunk]);
    const frames: Float32Array[] = [];
    let offset = 0;
    while (combined.length - offset >= this.#frameBytes) {
      const frame = new Float32Array(this.#frameBytes / FLOAT32_BYTES);
      for (let i = 0; i < frame.length; i += 1) {
        frame[i] = combined.readFloatLE(offset + i * FLOAT32_BYTES);
      }
      frames.push(frame);
      offset += this.#frameBytes;
    }
    this.#leftover = Buffer.from(combined.subarray(offset));
    return frames;
  }

  get pendingBytes(): number {
    return this.#leftover.length;
  }
}

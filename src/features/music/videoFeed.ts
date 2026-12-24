/**
 * H.264 Annex-B handling for feeding video into calls.
 *
 * `feedLiveVideo` wants one encoded access unit at a time. ffmpeg is asked
 * to emit AUD (access unit delimiter) NAL units (`aud=1`), so splitting is
 * simply: cut the byte stream at every AUD start code and emit the bytes
 * before it as one unit. A trailing partial unit is held until more data
 * arrives or the stream ends.
 */

const AUD_NAL_TYPE = 9;

function findStartCode(buf: Buffer, from: number): number {
  for (let i = from; i + 3 < buf.length; i += 1) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) {
      return i;
    }
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      return i;
    }
  }
  return -1;
}

function startCodeLength(buf: Buffer, at: number): number {
  return buf[at + 2] === 1 ? 3 : 4;
}

export class AnnexBSplitter {
  #buffer: Buffer = Buffer.alloc(0);

  /** Feed raw encoder bytes, get back complete access units (with AUDs). */
  push(chunk: Buffer): Uint8Array[] {
    if (chunk.length === 0) return [];
    this.#buffer = this.#buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buffer, chunk]);

    const units: Uint8Array[] = [];
    let searchFrom = 0;

    for (;;) {
      const at = findStartCode(this.#buffer, searchFrom);
      if (at < 0) break;
      const nalOffset = at + startCodeLength(this.#buffer, at);
      const nalType = nalOffset < this.#buffer.length ? (this.#buffer[nalOffset]! & 31) : -1;
      if (nalType !== AUD_NAL_TYPE) {
        searchFrom = at + 1;
        continue;
      }
      if (at === 0) {
        // First AUD at the very start: boundary before any data, skip the
        // whole start code so it is not re-found as a shorter code at at+1
        // (which would cut a bogus 1-byte unit).
        searchFrom = at + startCodeLength(this.#buffer, at);
        continue;
      }
      units.push(Uint8Array.from(this.#buffer.subarray(0, at)));
      this.#buffer = Buffer.from(this.#buffer.subarray(at));
      searchFrom = 0;
    }

    return units;
  }

  /** Flush whatever complete units remain when the stream ends. */
  flush(): Uint8Array[] {
    if (this.#buffer.length === 0) return [];
    const unit = Uint8Array.from(this.#buffer);
    this.#buffer = Buffer.alloc(0);
    return [unit];
  }
}

export interface VideoEncodeOptions {
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
}

/** ffmpeg args: decode any input to small H.264 Annex-B with AUDs on stdout. */
export function ffmpegVideoArgs(input: string, options: VideoEncodeOptions = {}): string[] {
  const width = options.width ?? 320;
  const height = options.height ?? 240;
  const fps = options.fps ?? 15;
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    input,
    '-an',
    '-vf',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height},setsar=1,fps=${fps}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    '-g',
    String(fps),
    '-keyint_min',
    String(fps),
    '-sc_threshold',
    '0',
    '-x264-params',
    'aud=1',
    '-f',
    'h264',
    'pipe:1',
  ];
}

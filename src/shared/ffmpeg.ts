import { existsSync } from 'node:fs';

/**
 * Single lazy resolver for the ffmpeg executable.
 *
 * Read at call time (never captured at module load): bootstrap code that
 * sets FFMPEG_PATH after imports must still take effect everywhere.
 * `FFMPEG_PATH` wins when the file exists; otherwise fall back to PATH.
 */
export function ffmpegPath(): string {
  const candidate = process.env.FFMPEG_PATH;
  if (candidate && existsSync(candidate)) return candidate;
  return 'ffmpeg';
}


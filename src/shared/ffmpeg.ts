import { existsSync } from 'node:fs';

/**
 * Single lazy resolver for the ffmpeg/ffprobe executables.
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

/** Sibling of ffmpegPath(): `FFPROBE_PATH` wins when it exists. */
export function ffprobePath(): string {
  const candidate = process.env.FFPROBE_PATH;
  if (candidate && existsSync(candidate)) return candidate;
  const ffmpeg = ffmpegPath();
  if (ffmpeg !== 'ffmpeg') {
    const sibling = ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
    if (sibling !== ffmpeg && existsSync(sibling)) return sibling;
  }
  return 'ffprobe';
}

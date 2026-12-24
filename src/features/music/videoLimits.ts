/**
 * Server-spec-based limits for video streaming.
 *
 * Video encoding (decode + H.264 encode) is the heaviest thing this bot
 * does. The profile scales resolution, frame rate and the maximum video
 * duration to the machine it runs on, so a weak box never gets a 1080p60
 * encode pushed at it. Env overrides win over detection:
 *
 *   MUSIC_VIDEO=off                 disable video entirely
 *   MUSIC_VIDEO_MAX_HEIGHT=360      cap height in pixels
 *   MUSIC_VIDEO_FPS=15              cap frame rate
 *   MUSIC_VIDEO_MAX_SECONDS=1200    cap video duration
 */
import { readFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';

export interface SystemSpecs {
  readonly cores: number;
  readonly memGB: number;
}

export interface VideoProfile {
  readonly allowVideo: boolean;
  readonly height: number;
  readonly fps: number;
  readonly maxDurationSec: number;
  readonly label: string;
}

const GB = 1024 * 1024 * 1024;

function countCpuInfoProcessors(): number {
  try {
    const text = readFileSync('/proc/cpuinfo', 'utf8');
    const count = text.split('\n').filter((line) => line.startsWith('processor')).length;
    return count > 0 ? count : 0;
  } catch {
    return 0;
  }
}

/** CPU cores + RAM of this machine. Falls back gracefully in sandboxes
 *  where os.cpus() is empty (observed on Termux/Android). */
export function detectSystemSpecs(): SystemSpecs {
  const cores = cpus().length || countCpuInfoProcessors() || 4;
  return { cores, memGB: totalmem() / GB };
}

/** Even 16:9 width for a given height (codecs want even dimensions). */
export function widthForHeight(height: number): number {
  return Math.max(160, Math.round((height * 16) / 9 / 2) * 2);
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Pick the video profile for a machine. Pure function of (specs, env) so
 * the tier logic is unit-testable without touching the host.
 */
export function videoProfileForSpecs(
  specs: SystemSpecs,
  env: Record<string, string | undefined> = {}
): VideoProfile {
  if (env.MUSIC_VIDEO?.trim().toLowerCase() === 'off') {
    return { allowVideo: false, height: 0, fps: 0, maxDurationSec: 0, label: 'off' };
  }

  const tier =
    specs.cores <= 2 || specs.memGB < 2
      ? { height: 240, fps: 15, maxDurationSec: 600 }
      : specs.cores <= 4 || specs.memGB < 4
        ? { height: 360, fps: 24, maxDurationSec: 1800 }
        : { height: 480, fps: 24, maxDurationSec: 3600 };

  const height = parsePositiveInt(env.MUSIC_VIDEO_MAX_HEIGHT) ?? tier.height;
  const fps = parsePositiveInt(env.MUSIC_VIDEO_FPS) ?? tier.fps;
  const maxDurationSec = parsePositiveInt(env.MUSIC_VIDEO_MAX_SECONDS) ?? tier.maxDurationSec;

  return {
    allowVideo: true,
    height,
    fps,
    maxDurationSec,
    label: `${height}p${fps}`,
  };
}

let cachedProfile: VideoProfile | null = null;

/** Profile for this process, detected once from the host specs. */
export function currentVideoProfile(): VideoProfile {
  cachedProfile ??= videoProfileForSpecs(detectSystemSpecs(), process.env);
  return cachedProfile;
}

/** Test hook: forget the cached profile so env changes take effect. */
export function resetVideoProfileCache(): void {
  cachedProfile = null;
}

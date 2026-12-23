import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TubePull, AudioFormat, VideoInfo } from 'tubepull';
import { heavyGate } from '../../shared/heavyGate.ts';
import { formatBytes } from '../../shared/format.ts';
import { fetchWithTimeout } from '../../shared/http.ts';

const exec = promisify(execFile);
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';

let youtubeCookiePath: string | null = null;

/** Cookie file written by the bot from the encrypted shared YouTube cookie. */
export function setYouTubeCookiePath(path: string | null): void {
  youtubeCookiePath = path;
  tubePullPromise = null;
}

export function getYouTubeCookiePath(): string | null {
  return youtubeCookiePath;
}

function ytdlpCookieArgs(): string[] {
  return youtubeCookiePath ? ['--cookies', youtubeCookiePath] : [];
}

/** Exposed for tests and for the downloader spec builders. */
export function youTubeCookieArgs(): string[] {
  return ytdlpCookieArgs();
}

function errorProperty(error: unknown, key: string): string {
  if (error !== null && typeof error === 'object') {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === 'string') return value;
  }
  return '';
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/** Size limit for regular users. Mods/sub-mods pass Infinity instead. */
export const YOUTUBE_MAX_BYTES = 50 * 1024 * 1024;

export class YouTubeTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YouTubeTooLargeError';
  }
}

export interface YouTubeDlResult {
  filePath: string;
  url: string;
  type: 'video' | 'audio';
  caption: string;
  title: string;
  duration: number | null;
  cleanup: () => Promise<void>;
  qualityLabel?: string;
  sizeBytes?: number;
}

export interface YouTubeDlOptions {
  timeoutMs?: number;
  /** Video quality selector: 'best', 'worst', '720p', '1080p60', bare '720'. */
  quality?: string;
  /** Audio format for audio downloads: mp3 (default), m4a, opus, flac, wav, original. */
  audioFormat?: string;
  /** Hard size ceiling in bytes. Infinity means unlimited (staff). */
  maxBytes?: number;
  /** Trim range (used by tests to keep downloads small). */
  range?: { start?: number | string; end?: number | string };
}

interface InfoJson {
  title?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  webpage_url?: string;
}

function getVideoId(url: string): string | null {
  const regex =
    /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|live|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i;
  const match = url.trim().match(regex);
  return match ? match[1]! : null;
}

function fmtDuration(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

function fmtMB(bytes: number): string {
  return formatBytes(bytes);
}

function buildCaption(title: string, author: string, duration: number | null, videoId: string): string {
  return [
    '*YouTube*',
    `_${title}_`,
    author ? `👤 ${author}` : '',
    duration ? `⏱ ${fmtDuration(duration)}` : '',
    `🔗 https://youtu.be/${videoId}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Searches YouTube videos and returns the first matching watch URL.
 */
export async function searchYoutube(query: string, options?: YouTubeDlOptions): Promise<string> {
  const searchUrl = new URL('https://www.youtube.com/results');
  searchUrl.searchParams.set('search_query', query);

  try {
    const response = await fetchWithTimeout(
      searchUrl.toString(),
      {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      },
      options?.timeoutMs ?? 25000
    );

    const html = await response.text();
    const match = /"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
    if (match?.[1]) return `https://www.youtube.com/watch?v=${match[1]}`;
    // The results page can come back empty (consent wall, bot check): ask
    // yt-dlp for the first search hit instead.
    try {
      const { stdout } = await exec(
        YTDLP,
        ['ytsearch1:' + query, '--get-id', '--no-warnings', '--no-playlist', ...ytdlpCookieArgs()],
        { timeout: options?.timeoutMs ?? 25000 }
      );
      const id = stdout.trim().split('\n')[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    } catch {
      // fall through to the friendly error
    }
    throw new Error('No YouTube result for that search');
  } catch (error: unknown) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new Error('YouTube search timed out');
    }
    throw error;
  }
}

export interface PlaylistEntry {
  id: string;
  title: string;
  /** 0 when the flat listing does not know it. */
  durationSec: number;
}

/**
 * Lists a YouTube playlist cheaply: `--flat-playlist` reads the entries
 * without resolving every video.
 */
export async function listYoutubePlaylist(url: string): Promise<PlaylistEntry[]> {
  const { stdout } = await exec(
    YTDLP,
    ['--flat-playlist', '-J', '--no-warnings', url, ...ytdlpCookieArgs()],
    { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }
  );
  const data = JSON.parse(stdout) as {
    entries?: Array<{ id?: string; title?: string; duration?: number | null } | null>;
  };
  return (data.entries ?? [])
    .filter((entry): entry is { id: string; title?: string; duration?: number | null } =>
      Boolean(entry && entry.id)
    )
    .map((entry) => ({
      id: entry.id,
      title: entry.title || entry.id,
      durationSec: Number(entry.duration ?? 0) || 0,
    }));
}

export interface YoutubeSearchResult {
  id: string;
  title: string;
  url: string;
  duration?: string;
  channel?: string;
}

function extractSearchResultsFromData(data: unknown, limit: number): YoutubeSearchResult[] {
  const out: YoutubeSearchResult[] = [];
  const seen = new Set<string>();

  const runsOf = (node: unknown): unknown[] | null => {
    if (node === null || typeof node !== 'object') return null;
    const runs = (node as Record<string, unknown>)['runs'];
    return Array.isArray(runs) ? runs : null;
  };
  const runsText = (runs: readonly unknown[]): string =>
    runs
      .map((run) =>
        run !== null && typeof run === 'object' && typeof (run as Record<string, unknown>)['text'] === 'string'
          ? String((run as Record<string, unknown>)['text'])
          : ''
      )
      .join('');

  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object' || out.length >= limit) return;
    if (Array.isArray(node)) {
      for (const child of node) {
        walk(child);
        if (out.length >= limit) return;
      }
      return;
    }
    const record = node as Record<string, unknown>;
    const videoId = typeof record['videoId'] === 'string' ? record['videoId'] : null;
    const titleRuns = runsOf(record['title']);
    const title = titleRuns ? runsText(titleRuns) : '';
    if (videoId && title && /^[A-Za-z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
      seen.add(videoId);
      const channelRuns = runsOf(record['ownerText']);
      const channel = channelRuns ? runsText(channelRuns) : '';
      const lengthNode = record['lengthText'];
      const duration =
        lengthNode !== null &&
        typeof lengthNode === 'object' &&
        typeof (lengthNode as Record<string, unknown>)['simpleText'] === 'string'
          ? String((lengthNode as Record<string, unknown>)['simpleText'])
          : undefined;
      out.push({
        id: videoId,
        title,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        ...(duration !== undefined ? { duration } : {}),
        ...(channel ? { channel } : {}),
      });
      return;
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(data);
  return out;
}

/**
 * Searches YouTube and returns up to `limit` distinct results (id/title/url).
 * Parses the embedded ytInitialData JSON; falls back to videoId harvesting
 * from the raw HTML when the JSON shape doesn't match expectations.
 */
export async function searchYoutubeMany(
  query: string,
  limit = 5,
  options?: YouTubeDlOptions
): Promise<YoutubeSearchResult[]> {
  const searchUrl = new URL('https://www.youtube.com/results');
  searchUrl.searchParams.set('search_query', query);

  try {
    const response = await fetchWithTimeout(
      searchUrl.toString(),
      {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      },
      options?.timeoutMs ?? 25000
    );
    const html = await response.text();

    const marker = 'var ytInitialData = ';
    const start = html.indexOf(marker);
    if (start >= 0) {
      const jsonStart = start + marker.length;
      const end = html.indexOf(';</script>', jsonStart);
      if (end > jsonStart) {
        try {
          const parsed = JSON.parse(html.slice(jsonStart, end));
          const rich = extractSearchResultsFromData(parsed, limit);
          if (rich.length > 0) return rich;
        } catch {
          // Fall through to regex harvest.
        }
      }
    }

    const ids: string[] = [];
    const seen = new Set<string>();
    for (const m of html.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)) {
      const id = m[1]!;
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
        if (ids.length >= limit) break;
      }
    }
    return ids.map((id) => ({ id, title: '', url: `https://www.youtube.com/watch?v=${id}` }));
  } catch (error: unknown) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new Error('YouTube search timed out');
    }
    throw error;
  }
}

/** Parses a quality token like '720p', '1080p60', 'best', 'worst', bare '720'. Returns null when not a quality. */
export function parseQualityToken(token?: string): string | null {
  if (!token) return null;
  const t = token.trim().toLowerCase();
  if (t === 'best' || t === 'worst') return t;
  const withP = /^(\d{3,4})p(\d{2})?$/.exec(t);
  if (withP) return `${parseInt(withP[1]!, 10)}p${withP[2] ?? ''}`;
  if (/^\d{3,4}$/.test(t)) return `${parseInt(t, 10)}p`;
  return null;
}

const AUDIO_FORMATS: readonly AudioFormat[] = ['mp3', 'm4a', 'opus', 'flac', 'wav', 'original'];

/** Parses an audio format token. Returns null when not an audio format. */
export function parseAudioFormatToken(token?: string): AudioFormat | null {
  if (!token) return null;
  const t = token.trim().toLowerCase() as AudioFormat;
  return AUDIO_FORMATS.includes(t) ? t : null;
}

export interface QualityCandidate {
  label: string;
  height: number;
  fps: number;
  estSizeBytes?: number;
}

interface ParsedQuality {
  height: number;
  fps: number | null;
}

/**
 * Picks the best downloadable quality for a request under a size ceiling.
 * Unknown estimates pass pre-selection; the actual file size is verified
 * after download. Returns null when nothing fits.
 */
export function pickVideoQuality(
  qualities: readonly QualityCandidate[],
  requested: string | undefined,
  maxBytes: number
): QualityCandidate | null {
  if (qualities.length === 0) return null;
  const sorted = [...qualities].sort((a, b) => b.height - a.height || b.fps - a.fps);
  const fits = (q: QualityCandidate): boolean =>
    !Number.isFinite(maxBytes) || q.estSizeBytes == null || q.estSizeBytes <= maxBytes;

  const req = (requested || 'best').trim().toLowerCase();
  if (req === 'worst') {
    const ascending = [...sorted].reverse();
    return ascending.find(fits) ?? null;
  }

  let target: ParsedQuality = { height: Number.POSITIVE_INFINITY, fps: null };
  if (req !== 'best') {
    const m = /^(\d{3,4})p(\d{2})?$/.exec(req);
    if (m) target = { height: parseInt(m[1]!, 10), fps: m[2] ? parseInt(m[2], 10) : null };
  }

  let candidates = sorted.filter((q) => q.height <= target.height && fits(q));
  if (target.fps != null) {
    const exactFps = candidates.filter((q) => q.fps === target.fps);
    if (exactFps.length > 0) candidates = exactFps;
  }
  return candidates[0] ?? null;
}

function tooLargeMessage(
  type: 'video' | 'audio',
  capBytes: number,
  smallestLabel: string,
  smallestBytes: number | null,
  underLimitLabels: string[]
): string {
  const cap = fmtMB(capBytes);
  if (type === 'audio') {
    return smallestBytes != null
      ? `That audio is at least ~${fmtMB(smallestBytes)} MB, above the ${cap} limit. Try a shorter video.`
      : `That audio exceeds the ${cap} limit.`;
  }
  if (underLimitLabels.length > 0) {
    return `No quality fits within ${cap} for that video. Available under the limit: ${underLimitLabels.join(', ')}`;
  }
  return smallestBytes != null
    ? `The smallest available quality (${smallestLabel}) is ~${fmtMB(smallestBytes)} MB, above the ${cap} limit. Try a shorter video.`
    : `That video exceeds the ${cap} limit at every quality.`;
}

// ---------------------------------------------------------------------------
// tubepull path (primary)
// ---------------------------------------------------------------------------

let tubePullPromise: Promise<TubePull> | null = null;

async function getTubePull(): Promise<TubePull> {
  // Only pass an explicit ffmpeg path when it exists on this machine;
  // otherwise let tubepull resolve its own (ffmpeg-static / PATH).
  // tubepull (and its ffmpeg-static payload) is imported lazily so boot
  // does not pay for it until the first download command runs.
  const ffmpegCandidate = process.env.TUBEPULL_FFMPEG_PATH || process.env.FFMPEG_PATH || undefined;
  const ffmpegPath = ffmpegCandidate && existsSync(ffmpegCandidate) ? ffmpegCandidate : undefined;
  tubePullPromise ??= (async () => {
    const { TubePull: TubePullImpl } = await import('tubepull');
    return TubePullImpl.create({
      ...(ffmpegPath ? { ffmpegPath } : {}),
      ...(youtubeCookiePath ? { cookies: youtubeCookiePath } : {}),
    });
  })().catch((error) => {
    tubePullPromise = null;
    throw error;
  });
  return tubePullPromise;
}

function tubepullEnabled(): boolean {
  return process.env.YOUTUBE_ENGINE !== 'yt-dlp';
}

/** Metadata + available qualities for a video (used by commands/tests). */
export async function getYouTubeInfo(url: string) {
  const yt = await getTubePull();
  const info: VideoInfo = await yt.getInfo(url);
  return {
    title: info.title,
    author: info.author,
    durationSec: info.durationSec,
    qualities: info.qualities.map((q) => ({
      label: q.label,
      height: q.height,
      fps: q.fps,
      estSizeBytes: q.estSizeBytes,
    })),
    audioQualities: info.audioQualities.map((a) => ({
      label: a.label,
      bitrateKbps: a.bitrateKbps,
      estSizeBytes: a.estSizeBytes,
    })),
  };
}

async function downloadWithTubePull(
  url: string,
  type: 'video' | 'audio',
  options: YouTubeDlOptions & { maxBytes: number }
): Promise<YouTubeDlResult> {
  const videoId = getVideoId(url);
  if (!videoId) throw new Error('That is not a valid YouTube link');

  const yt = await getTubePull();
  const info = await yt.getInfo(url);
  if (info.isLive) throw new Error('Live streams cannot be downloaded');

  const dir = await mkdtemp(join(tmpdir(), type === 'video' ? 'yt-video-' : 'yt-audio-'));
  const cleanup = async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    const signal = AbortSignal.timeout(options.timeoutMs ?? 600_000);
    let filePath: string;
    let sizeBytes: number;
    let qualityLabel: string | undefined;

    if (type === 'video') {
      const candidates: QualityCandidate[] = info.qualities.map((q) => ({
        label: q.label,
        height: q.height,
        fps: q.fps,
        ...(q.estSizeBytes !== undefined ? { estSizeBytes: q.estSizeBytes } : {}),
      }));
      const picked = pickVideoQuality(candidates, options.quality, options.maxBytes);
      if (!picked) {
        const known = candidates.filter((q) => q.estSizeBytes != null);
        const smallest = known.length ? known[known.length - 1]! : candidates[candidates.length - 1];
        const underLimit = candidates
          .filter((q) => q.estSizeBytes != null && q.estSizeBytes <= options.maxBytes)
          .map((q) => q.label);
        throw new YouTubeTooLargeError(
          tooLargeMessage('video', options.maxBytes, smallest?.label ?? 'unknown', smallest?.estSizeBytes ?? null, underLimit)
        );
      }
      qualityLabel = picked.label;
      const selector = picked.label.replace(/\s+HDR$/i, '');
      const result = await heavyGate.run(() =>
        yt.download(info, {
          type: 'video',
          quality: selector as never,
          outputDir: dir,
          overwrite: true,
          ...(options.range ? { range: options.range } : {}),
          signal,
        }),
        180_000
      );
      filePath = result.path;
      sizeBytes = result.sizeBytes;
    } else {
      const audioFormat = parseAudioFormatToken(options.audioFormat) ?? 'mp3';
      const knownAudio = info.audioQualities.filter((a) => a.estSizeBytes != null);
      if (Number.isFinite(options.maxBytes) && knownAudio.length > 0) {
        const smallestEst = Math.min(...knownAudio.map((a) => a.estSizeBytes!));
        if (smallestEst > options.maxBytes) {
          throw new YouTubeTooLargeError(tooLargeMessage('audio', options.maxBytes, '', smallestEst, []));
        }
      }
      const result = await heavyGate.run(() =>
        yt.download(info, {
          type: 'audio',
          audioFormat,
          outputDir: dir,
          overwrite: true,
          ...(options.range ? { range: options.range } : {}),
          signal,
        }),
        180_000
      );
      filePath = result.path;
      sizeBytes = result.sizeBytes;
      if (result.audio) {
        qualityLabel = `${Math.max(1, Math.round(result.audio.bitrate / 1000))}kbps ${result.container}`;
      }
    }

    const actualBytes = sizeBytes || (await stat(filePath)).size;
    if (Number.isFinite(options.maxBytes) && actualBytes > options.maxBytes) {
      throw new YouTubeTooLargeError(
        `Downloaded file is ${fmtMB(actualBytes)} MB, above the ${fmtMB(options.maxBytes)} limit. Try a lower quality or a shorter video.`
      );
    }

    const title = info.title.slice(0, 200);
    return {
      filePath,
      url: `file://${filePath}`,
      type,
      caption: buildCaption(title, info.author, info.durationSec, videoId),
      title,
      duration: info.durationSec ?? null,
      cleanup,
      ...(qualityLabel !== undefined ? { qualityLabel } : {}),
      sizeBytes: actualBytes,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// yt-dlp fallback path
// ---------------------------------------------------------------------------

interface DownloadSpec {
  dirPrefix: string;
  type: 'video' | 'audio';
  ytdlpArgs: (dir: string, videoUrl: string) => string[];
  filePattern: RegExp;
  emptyError: string;
}

function requestedHeight(quality?: string): number | null {
  const parsed = parseQualityToken(quality);
  if (!parsed || parsed === 'best' || parsed === 'worst') return null;
  const m = /^(\d{3,4})p/.exec(parsed);
  return m ? parseInt(m[1]!, 10) : null;
}

async function runYouTubeDownload(
  url: string,
  spec: DownloadSpec,
  options: YouTubeDlOptions & { maxBytes: number }
): Promise<YouTubeDlResult> {
  const videoId = getVideoId(url);
  if (!videoId) throw new Error('That is not a valid YouTube link');

  const dir = await mkdtemp(join(tmpdir(), spec.dirPrefix));
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

  try {
    try {
      await heavyGate.run(
        () =>
          exec(YTDLP, [...spec.ytdlpArgs(dir, videoUrl), ...ytdlpCookieArgs()], {
            timeout: options.timeoutMs ?? 600_000,
            maxBuffer: 16 * 1024 * 1024,
          }),
        180_000
      );
    } catch (error: unknown) {
      if (errorProperty(error, 'code') === 'ENOENT') {
        throw new Error('yt-dlp is not installed or not found in system PATH');
      }
      const output = errorProperty(error, 'stderr') || errorProperty(error, 'message');
      if (/max-filesize/i.test(output)) {
        throw new YouTubeTooLargeError(`That ${spec.type} exceeds the ${fmtMB(options.maxBytes)} limit. Try a lower quality or a shorter video.`);
      }
      if (/Sign in|age|members-only|private/i.test(output)) {
        throw new Error('That video is private, age-restricted or members-only');
      }
      if (/Heavy-job queue timeout/i.test(output)) {
        throw new Error('Another download or render is still in progress, please wait for it to finish and try again.');
      }
      const reason = /ERROR:\s*(?:\[youtube\]\s*)?([^\n]+)/.exec(output)?.[1]?.trim();
      throw new Error(
        reason ? `YouTube: ${reason.slice(0, 160)}` : 'YouTube refused the download. Try another link'
      );
    }

    const files = await readdir(dir);
    const mediaName = files.find((name) => spec.filePattern.test(name));
    if (!mediaName) throw new Error(spec.emptyError);

    const fullPath = join(dir, mediaName);
    const actualBytes = (await stat(fullPath)).size;
    if (Number.isFinite(options.maxBytes) && actualBytes > options.maxBytes) {
      throw new YouTubeTooLargeError(
        `Downloaded file is ${fmtMB(actualBytes)} MB, above the ${fmtMB(options.maxBytes)} limit. Try a lower quality or a shorter video.`
      );
    }

    const infoName = files.find((name) => name.endsWith('.info.json'));
    let info: InfoJson = {};
    if (infoName) {
      try {
        info = JSON.parse(await readFile(join(dir, infoName), 'utf8')) as InfoJson;
      } catch {
        // ignore JSON parse error
      }
    }

    const title = (info.title ?? (spec.type === 'audio' ? 'YouTube audio' : 'YouTube video')).slice(0, 200);
    const author = info.uploader ?? info.channel ?? '';
    const cleanup = async () => {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    };

    return {
      filePath: fullPath,
      url: `file://${fullPath}`,
      type: spec.type,
      caption: buildCaption(title, author, info.duration ?? null, videoId),
      title,
      duration: info.duration ?? null,
      cleanup,
      sizeBytes: actualBytes,
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function videoFormatArg(quality: string | undefined, maxBytes: number): string {
  const height = requestedHeight(quality);
  if (height != null) {
    return `bv*[height<=${height}][ext=mp4]+ba[ext=m4a]/bv*[height<=${height}]+ba/b[height<=${height}]/b`;
  }
  if (quality === 'worst') return 'wv/w';
  return Number.isFinite(maxBytes)
    ? 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b'
    : 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b';
}

async function downloadVideoYtDlp(
  url: string,
  options: YouTubeDlOptions & { maxBytes: number }
): Promise<YouTubeDlResult> {
  const format = videoFormatArg(options.quality, options.maxBytes);
  const height = requestedHeight(options.quality);
  const result = await runYouTubeDownload(
    url,
    {
      dirPrefix: 'yt-dl-',
      type: 'video',
      ytdlpArgs: (dir, videoUrl) => [
        '--no-playlist',
        '--no-warnings',
        '--no-mtime',
        '--no-progress',
        '--no-part',
        '-f',
        format,
        '--merge-output-format',
        'mp4',
        ...(Number.isFinite(options.maxBytes) ? ['--max-filesize', String(options.maxBytes)] : []),
        '--write-info-json',
        '-o',
        join(dir, 'video.%(ext)s'),
        videoUrl,
      ],
      filePattern: /\.(mp4|mkv|webm|mov)$/i,
      emptyError: 'YouTube gave no video file',
    },
    options
  );
  if (height != null) result.qualityLabel = `${height}p`;
  return result;
}

async function downloadAudioYtDlp(
  url: string,
  options: YouTubeDlOptions & { maxBytes: number }
): Promise<YouTubeDlResult> {
  const fmt = parseAudioFormatToken(options.audioFormat) ?? 'mp3';
  const extractArgs =
    fmt === 'original'
      ? ['-f', 'bestaudio/best']
      : ['-f', 'bestaudio/best', '-x', '--audio-format', fmt, ...(fmt === 'mp3' ? ['--audio-quality', '128K'] : [])];
  return runYouTubeDownload(
    url,
    {
      dirPrefix: 'yt-audio-',
      type: 'audio',
      ytdlpArgs: (dir, videoUrl) => [
        '--no-playlist',
        '--no-warnings',
        '--no-mtime',
        '--no-progress',
        '--no-part',
        ...extractArgs,
        ...(Number.isFinite(options.maxBytes) ? ['--max-filesize', String(options.maxBytes)] : []),
        '--write-info-json',
        '-o',
        join(dir, 'audio.%(ext)s'),
        videoUrl,
      ],
      filePattern: /\.(mp3|m4a|opus|ogg|webm|aac|wav|flac)$/i,
      emptyError: 'YouTube gave no audio file',
    },
    options
  );
}

// ---------------------------------------------------------------------------
// Public entry points: tubepull first, yt-dlp fallback on engine errors.
// Size-limit errors are definitive and never fall back.
// ---------------------------------------------------------------------------

/**
 * Downloads a YouTube video at the requested quality (any available),
 * subject to `maxBytes` (default 50 MB; pass Infinity for staff).
 */
export async function youtubeDl(
  url: string,
  options: YouTubeDlOptions = {}
): Promise<YouTubeDlResult> {
  const maxBytes = options.maxBytes ?? YOUTUBE_MAX_BYTES;
  if (tubepullEnabled()) {
    try {
      return await downloadWithTubePull(url, 'video', { ...options, maxBytes });
    } catch (error) {
      if (error instanceof YouTubeTooLargeError) throw error;
      console.warn(`[youtube] tubepull video failed, falling back to yt-dlp: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return downloadVideoYtDlp(url, { ...options, maxBytes });
}

/**
 * Downloads YouTube audio (default MP3), subject to `maxBytes`
 * (default 50 MB; pass Infinity for staff).
 */
export async function youtubeAudioDl(
  url: string,
  options: YouTubeDlOptions = {}
): Promise<YouTubeDlResult> {
  const maxBytes = options.maxBytes ?? YOUTUBE_MAX_BYTES;
  if (tubepullEnabled()) {
    try {
      return await downloadWithTubePull(url, 'audio', { ...options, maxBytes });
    } catch (error) {
      if (error instanceof YouTubeTooLargeError) throw error;
      console.warn(`[youtube] tubepull audio failed, falling back to yt-dlp: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return downloadAudioYtDlp(url, { ...options, maxBytes });
}

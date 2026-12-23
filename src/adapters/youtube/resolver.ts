import { getYouTubeInfo, searchYoutube } from '../../features/download/youtube.ts';
import type { MusicResolver, ResolvedTrack } from '../../commands/registry.ts';

export interface YouTubeSource {
  search(query: string): Promise<string>;
  info(url: string): Promise<{ title?: string; durationSec?: number } | null>;
}

const defaultSource: YouTubeSource = {
  search: (query) => searchYoutube(query),
  info: async (url) => {
    const info = await getYouTubeInfo(url);
    return info ? { title: info.title, durationSec: info.durationSec } : null;
  },
};

/**
 * Resolves a query or URL through the ported YouTube downloader, which uses
 * the shared cookie file when one is configured. No network in tests:
 * inject a YouTubeSource.
 */
export class TubepullResolver implements MusicResolver {
  readonly #source: YouTubeSource;

  constructor(source: YouTubeSource = defaultSource) {
    this.#source = source;
  }

  async resolve(query: string): Promise<ResolvedTrack> {
    const trimmed = query.trim();
    if (!trimmed) throw new Error('empty song query');
    const url = /^https?:\/\//i.test(trimmed) ? trimmed : await this.#source.search(trimmed);
    const info = await this.#source.info(url);
    return {
      title: info?.title ?? trimmed,
      url,
      durationSec: info?.durationSec ?? 0,
    };
  }
}

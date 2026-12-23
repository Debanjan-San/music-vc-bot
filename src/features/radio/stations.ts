import { fetchWithTimeout } from '../../shared/http.ts';
import { shortId } from '../../shared/ids.ts';

/**
 * Radio Browser directory client.
 *
 * Radio Browser (radio-browser.info) is a free community database of
 * internet radio stations with no API key. It backs the `.radio` command:
 * browse countries, then states/cities, then stations, or search by name.
 */

export interface RadioCountry {
  readonly name: string;
  readonly stationCount: number;
}

export interface RadioState {
  readonly name: string;
  readonly stationCount: number;
}

export interface RadioStation {
  readonly name: string;
  readonly url: string;
  readonly country: string;
  readonly state: string;
  readonly bitrate: number;
  readonly codec: string;
  readonly votes: number;
}

export interface StationQuery {
  readonly country?: string;
  readonly state?: string;
  readonly name?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export type FetchText = (url: string) => Promise<string>;

const BASES = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
] as const;

async function defaultFetchText(url: string): Promise<string> {
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        'User-Agent': 'music-vc-bot/0.1 (https://github.com/Debanjan-San/music-vc-bot)',
        Accept: 'application/json',
      },
    },
    10_000
  );
  if (!response.ok) throw new Error(`radio browser HTTP ${response.status}`);
  return response.text();
}

interface RawStation {
  name?: unknown;
  url?: unknown;
  url_resolved?: unknown;
  country?: unknown;
  state?: unknown;
  bitrate?: unknown;
  codec?: unknown;
  votes?: unknown;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function mapStation(raw: RawStation): RadioStation | null {
  const name = asText(raw.name);
  const url = asText(raw.url_resolved) || asText(raw.url);
  if (!name || !/^https?:\/\//i.test(url)) return null;
  return {
    name,
    url,
    country: asText(raw.country),
    state: asText(raw.state),
    bitrate: asNumber(raw.bitrate),
    codec: asText(raw.codec).toUpperCase(),
    votes: asNumber(raw.votes),
  };
}

export class RadioBrowserClient {
  readonly #fetchText: FetchText;

  constructor(fetchText: FetchText = defaultFetchText) {
    this.#fetchText = fetchText;
  }

  async #getJson(path: string): Promise<unknown> {
    let lastError: unknown = null;
    for (const base of BASES) {
      try {
        const text = await this.#fetchText(`${base}${path}`);
        return JSON.parse(text) as unknown;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('radio browser unavailable');
  }

  async getCountries(page: number, pageSize = 20): Promise<RadioCountry[]> {
    const data = await this.#getJson(
      `/json/countries?order=stationcount&reverse=true&hidebroken=true&limit=${pageSize}&offset=${(page - 1) * pageSize}`
    );
    if (!Array.isArray(data)) return [];
    return data
      .map((row) => {
        const record = row as Record<string, unknown>;
        return { name: asText(record['name']), stationCount: asNumber(record['stationcount']) };
      })
      .filter((country) => country.name.length > 0);
  }

  /** Countries whose name matches the text (for typed `.radio <country>` search). */
  async searchCountries(name: string): Promise<RadioCountry[]> {
    const data = await this.#getJson(
      `/json/countries?name=${encodeURIComponent(name)}&order=stationcount&reverse=true&hidebroken=true&limit=20`
    );
    if (!Array.isArray(data)) return [];
    return data
      .map((row) => {
        const record = row as Record<string, unknown>;
        return { name: asText(record['name']), stationCount: asNumber(record['stationcount']) };
      })
      .filter((country) => country.name.length > 0);
  }

  async getStates(country: string, page: number, pageSize = 20): Promise<RadioState[]> {
    // The upstream /states endpoint ignores the country filter (it returns
    // the global top states), so aggregate states from a stations sample
    // for this country instead. Counts are sample counts, good enough for
    // browsing order.
    const data = await this.#getJson(
      `/json/stations/search?country=${encodeURIComponent(country)}&order=clickcount&reverse=true&hidebroken=true&limit=200&offset=0`
    );
    if (!Array.isArray(data)) return [];
    const counts = new Map<string, number>();
    for (const row of data) {
      const station = mapStation(row as RawStation);
      if (station && station.state) {
        counts.set(station.state, (counts.get(station.state) ?? 0) + 1);
      }
    }
    const all = [...counts.entries()]
      .map(([name, stationCount]) => ({ name, stationCount }))
      .sort((a, b) => b.stationCount - a.stationCount);
    return all.slice((page - 1) * pageSize, page * pageSize);
  }

  async searchStations(query: StationQuery): Promise<RadioStation[]> {
    const params = new URLSearchParams({
      order: 'clickcount',
      reverse: 'true',
      hidebroken: 'true',
      limit: String(query.limit ?? 20),
      offset: String(query.offset ?? 0),
    });
    if (query.country) params.set('country', query.country);
    if (query.state) params.set('state', query.state);
    if (query.name) params.set('name', query.name);

    const data = await this.#getJson(`/json/stations/search?${params.toString()}`);
    if (!Array.isArray(data)) return [];
    return data
      .map((row) => mapStation(row as RawStation))
      .filter((station): station is RadioStation => station !== null);
  }
}

/**
 * Short-lived server-side cache so list rows can reference stations by a
 * short token plus index instead of embedding long stream URLs in row ids.
 */
export class StationSelectionCache {
  readonly #now: () => number;
  readonly #ttlMs: number;
  readonly #entries = new Map<string, { stations: readonly RadioStation[]; at: number }>();

  constructor(now: () => number = () => Date.now(), ttlMs = 15 * 60_000) {
    this.#now = now;
    this.#ttlMs = ttlMs;
  }

  put(stations: readonly RadioStation[]): string {
    this.#sweep();
    const token = shortId(4);
    this.#entries.set(token, { stations, at: this.#now() });
    return token;
  }

  pick(token: string, index: number): RadioStation | null {
    const entry = this.#entries.get(token);
    if (!entry) return null;
    if (this.#now() - entry.at > this.#ttlMs) {
      this.#entries.delete(token);
      return null;
    }
    return entry.stations[index] ?? null;
  }

  #sweep(): void {
    const now = this.#now();
    for (const [token, entry] of this.#entries) {
      if (now - entry.at > this.#ttlMs) this.#entries.delete(token);
    }
  }
}

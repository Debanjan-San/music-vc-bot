import { defineCommand } from '../compat.ts';
import type { MusicCommandContext, ZapoClientAdapter } from '../compat.ts';
import { isUserGroupAdmin } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';
import {
  RadioBrowserClient,
  StationSelectionCache,
} from '../../features/radio/stations.ts';
import type { RadioStation } from '../../features/radio/stations.ts';

export interface RadioDirectory {
  getCountries(page: number, pageSize?: number): Promise<readonly { name: string; stationCount: number }[]>;
  getStates(country: string, page: number, pageSize?: number): Promise<readonly { name: string; stationCount: number }[]>;
  searchStations(query: {
    country?: string;
    state?: string;
    name?: string;
    limit?: number;
    offset?: number;
  }): Promise<RadioStation[]>;
}

const PAGE_SIZE = 15;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function dec(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stationDesc(station: RadioStation): string {
  const place = [station.state, station.country].filter(Boolean).join(', ');
  const quality = station.bitrate > 0 ? `${station.bitrate} kbps ${station.codec}`.trim() : station.codec;
  return [place, quality].filter(Boolean).join(' · ');
}

export function createRadioCommand(
  directory: RadioDirectory = new RadioBrowserClient(),
  cache: StationSelectionCache = new StationSelectionCache()
) {
  async function sendList(
    ctx: MusicCommandContext,
    payload: {
      title: string;
      text: string;
      sectionTitle: string;
      rows: { id: string; title: string; description?: string }[];
      footer?: string;
    }
  ): Promise<void> {
    await ctx.client
      .send(ctx.roomId)
      .list({
        title: payload.title,
        text: payload.text,
        ...(payload.footer ? { footer: payload.footer } : {}),
        buttonText: 'Open',
        sections: [{ title: payload.sectionTitle, rows: payload.rows }],
      })
      .reply(ctx.msg.message())
      .then(undefined, () => null);
  }

  async function showCountries(ctx: MusicCommandContext, page: number): Promise<void> {
    const countries = await directory.getCountries(page, PAGE_SIZE);
    const rows = countries.map((country) => ({
      id: `cmd:radio country ${enc(country.name)} 1`,
      title: truncate(country.name, 24),
      description: `${country.stationCount} stations`,
    }));
    if (countries.length === PAGE_SIZE) {
      rows.push({ id: `cmd:radio countries ${page + 1}`, title: 'Next page', description: `Countries page ${page + 1}` });
    }
    await sendList(ctx, {
      title: '📻 Radio',
      text: `Pick a country (page ${page})`,
      sectionTitle: 'Countries',
      rows,
    });
  }

  async function showCountry(ctx: MusicCommandContext, country: string, page: number): Promise<void> {
    const states = await directory.getStates(country, page, PAGE_SIZE);
    const rows = [
      {
        id: `cmd:radio stations ${enc(country)} - 1`,
        title: truncate(`All stations in ${country}`, 24),
        description: 'Everywhere in this country',
      },
      ...states.map((state) => ({
        id: `cmd:radio stations ${enc(country)} ${enc(state.name)} 1`,
        title: truncate(state.name, 24),
        description: `${state.stationCount} stations`,
      })),
    ];
    if (states.length === PAGE_SIZE) {
      rows.push({ id: `cmd:radio country ${enc(country)} ${page + 1}`, title: 'Next page', description: `Cities page ${page + 1}` });
    }
    await sendList(ctx, {
      title: '📻 Radio',
      text: `${country}: pick a city or region`,
      sectionTitle: 'Cities and regions',
      rows,
    });
  }

  async function showStations(
    ctx: MusicCommandContext,
    query: { country?: string; state?: string; name?: string },
    page: number,
    title: string
  ): Promise<void> {
    const stations = await directory.searchStations({
      ...query,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });
    if (stations.length === 0) {
      await ctx.reply('📻 No radio stations found for that search.');
      return;
    }
    const token = cache.put(stations);
    const rows = stations.map((station, index) => ({
      id: `cmd:radio play ${token} ${index}`,
      title: truncate(station.name, 24),
      ...(stationDesc(station) ? { description: truncate(stationDesc(station), 72) } : {}),
    }));
    if (stations.length === PAGE_SIZE) {
      const nextId = query.name
        ? `cmd:radio search ${enc(query.name)} ${page + 1}`
        : `cmd:radio stations ${enc(query.country ?? '')} ${query.state ? enc(query.state) : '-'} ${page + 1}`;
      rows.push({ id: nextId, title: 'Next page', description: `Stations page ${page + 1}` });
    }
    await sendList(ctx, {
      title: '📻 Radio',
      text: title,
      sectionTitle: `Stations page ${page}`,
      rows,
    });
  }

  async function playStation(ctx: MusicCommandContext, token: string, index: number): Promise<void> {
    const station = cache.pick(token, index);
    if (!station) {
      await ctx.reply('📻 That station list expired. Run .radio again.');
      return;
    }
    const isAdmin =
      ctx.isMod ||
      ctx.isSubMod ||
      (await isUserGroupAdmin(ctx.client, ctx.roomId, ctx.senderPhone));
    const res = await MusicPlayerService.enqueueRadio({
      client: ctx.client as unknown as ZapoClientAdapter,
      groupJid: ctx.roomId,
      station,
      requestedBy: ctx.senderName || ctx.senderPhone,
      requestedByPhone: ctx.senderPhone,
      isPrivileged: isAdmin,
    });
    if ('error' in res) {
      await ctx.reply(`🚫 ${res.error}`);
      return;
    }
    if (res.joinHint) {
      await ctx.reply(
        `📻 ${station.name} queued. Start a voice chat and ring me, I will join and play it.`
      );
      return;
    }
    await ctx.reply(
      res.startedNow
        ? `📻 Playing radio: ${station.name}`
        : `📻 Queued #${res.position}: ${station.name}`
    );
  }

  return defineCommand(
    {
      name: 'radio',
      aliases: ['fm'],
      description: 'Browse and play live radio by country, city, or search',
      usage: '[country | search <query>]',
      examples: ['India', 'search lofi', 'https://stream.example.com/live'],
      category: 'music',
      cooldown: 3,
    },
    async (ctx) => {
      const args = [...ctx.args];
      const sub = (args[0] ?? '').toLowerCase();
      const pageOf = (value: string | undefined): number => {
        const n = Number.parseInt(value ?? '1', 10);
        return Number.isFinite(n) && n > 0 ? n : 1;
      };

      try {
        if (sub === '' || sub === 'countries') {
          await showCountries(ctx, pageOf(args[1]));
        } else if (sub === 'country') {
          await showCountry(ctx, dec(args[1] ?? ''), pageOf(args[2]));
        } else if (sub === 'stations') {
          const country = dec(args[1] ?? '');
          const stateRaw = args[2] ?? '-';
          const state = stateRaw === '-' ? undefined : dec(stateRaw);
          await showStations(
            ctx,
            {
              ...(country ? { country } : {}),
              ...(state ? { state } : {}),
            },
            pageOf(args[3]),
            state ? `${state}, ${country}` : country
          );
        } else if (sub === 'search') {
          const rest = args.slice(1);
          const last = rest[rest.length - 1];
          const maybePage = last !== undefined && /^\d+$/.test(last) && rest.length > 1 ? Number.parseInt(last, 10) : 1;
          const queryParts = maybePage > 1 || (last !== undefined && /^\d+$/.test(last) && rest.length > 1) ? rest.slice(0, -1) : rest;
          const query = dec(queryParts.join(' ')).trim();
          if (!query) {
            await showCountries(ctx, 1);
            return;
          }
          await showStations(ctx, { name: query }, maybePage, `Results for "${query}"`);
        } else if (sub === 'play') {
          await playStation(ctx, args[1] ?? '', Number.parseInt(args[2] ?? '-1', 10));
        } else {
          // Bare text: treat as a station name search.
          await showStations(ctx, { name: ctx.raw.trim() }, 1, `Results for "${ctx.raw.trim()}"`);
        }
      } catch (error) {
        console.warn(`[radio] browse failed: ${error instanceof Error ? error.message : String(error)}`);
        await ctx.reply('📻 Radio browser is unavailable right now. Try again in a minute.');
      }
    }
  );
}

export default createRadioCommand();

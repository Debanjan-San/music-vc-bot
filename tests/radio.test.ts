import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RadioBrowserClient,
  StationSelectionCache,
  mapStation,
} from '../src/features/radio/stations.ts';
import type { RadioStation } from '../src/features/radio/stations.ts';
import { CommandRegistry } from '../src/commands/registry.ts';
import { toBotCommand } from '../src/commands/compat.ts';
import type { MusicClient, MusicListPayload, MusicMessageSender } from '../src/commands/compat.ts';
import { createRadioCommand } from '../src/commands/music/radio.ts';
import type { RadioDirectory } from '../src/commands/music/radio.ts';
import { MusicPlayerService } from '../src/features/music/musicPlayerService.ts';
import { musicQueueManager } from '../src/features/music/musicQueueManager.ts';

const station1: RadioStation = {
  name: 'Radio Mirchi 98.3 FM',
  url: 'https://stream.example.com/mirchi',
  country: 'India',
  state: 'Maharashtra',
  bitrate: 128,
  codec: 'MP3',
  votes: 42,
};
const station2: RadioStation = {
  name: 'LoFi Beats Radio',
  url: 'https://stream.example.com/lofi',
  country: 'Netherlands',
  state: 'North Holland',
  bitrate: 64,
  codec: 'AAC',
  votes: 7,
};

test('mapStation prefers url_resolved and rejects unusable rows', () => {
  const mapped = mapStation({
    name: '  Some Station ',
    url: 'http://old.example.com/stream',
    url_resolved: 'https://new.example.com/stream',
    country: 'India',
    state: 'Goa',
    bitrate: '128',
    codec: 'mp3',
    votes: 10,
  });
  assert.ok(mapped);
  assert.equal(mapped.name, 'Some Station');
  assert.equal(mapped.url, 'https://new.example.com/stream');
  assert.equal(mapped.bitrate, 128);
  assert.equal(mapped.codec, 'MP3');

  assert.equal(mapStation({ name: '', url: 'https://x.example.com' }), null);
  assert.equal(mapStation({ name: 'No URL' }), null);
  assert.equal(mapStation({ name: 'Bad', url: 'ftp://x.example.com' }), null);
});

test('client parses countries and builds paged search URLs', async () => {
  const urls: string[] = [];
  const client = new RadioBrowserClient(async (url: string) => {
    urls.push(url);
    if (url.includes('/json/countries')) {
      return JSON.stringify([
        { name: 'India', stationcount: 500 },
        { name: '', stationcount: 3 },
      ]);
    }
    return JSON.stringify([
      { name: 'S1', url_resolved: 'https://s1.example.com', country: 'India', state: 'Goa', bitrate: 96, codec: 'AAC', votes: 1 },
      { name: 'Broken', url_resolved: '', url: '' },
    ]);
  });

  const countries = await client.getCountries(2, 20);
  assert.deepEqual(countries, [{ name: 'India', stationCount: 500 }]);
  assert.match(urls[0] ?? '', /offset=20/);
  assert.match(urls[0] ?? '', /hidebroken=true/);

  const stations = await client.searchStations({ country: 'India', state: 'Goa', limit: 15, offset: 15 });
  assert.equal(stations.length, 1);
  assert.equal(stations[0]?.name, 'S1');
  assert.match(urls[1] ?? '', /country=India/);
  assert.match(urls[1] ?? '', /state=Goa/);
  assert.match(urls[1] ?? '', /offset=15/);
});

test('getStates aggregates real states for the country from a stations sample', async () => {
  const client = new RadioBrowserClient(async (url: string) => {
    assert.match(url, /country=India/);
    return JSON.stringify([
      { name: 'S1', url_resolved: 'https://s1.example.com', country: 'India', state: 'Goa', bitrate: 96, codec: 'AAC' },
      { name: 'S2', url_resolved: 'https://s2.example.com', country: 'India', state: 'Goa', bitrate: 96, codec: 'AAC' },
      { name: 'S3', url_resolved: 'https://s3.example.com', country: 'India', state: 'Punjab', bitrate: 96, codec: 'AAC' },
      { name: 'S4', url_resolved: 'https://s4.example.com', country: 'India', state: '', bitrate: 96, codec: 'AAC' },
    ]);
  });
  const states = await client.getStates('India', 1, 20);
  assert.deepEqual(states, [
    { name: 'Goa', stationCount: 2 },
    { name: 'Punjab', stationCount: 1 },
  ]);
});

test('client falls back to the next radio browser mirror', async () => {
  let calls = 0;
  const client = new RadioBrowserClient(async () => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    return JSON.stringify([{ name: 'India', stationcount: 1 }]);
  });
  const countries = await client.getCountries(1);
  assert.equal(countries.length, 1);
  assert.equal(calls, 2);
});

test('selection cache round-trips and expires', () => {
  let now = 1000;
  const cache = new StationSelectionCache(() => now, 100);
  const token = cache.put([station1, station2]);
  assert.equal(cache.pick(token, 0)?.name, station1.name);
  assert.equal(cache.pick(token, 1)?.name, station2.name);
  assert.equal(cache.pick(token, 9), null);
  assert.equal(cache.pick('missing', 0), null);
  now += 101;
  assert.equal(cache.pick(token, 0), null, 'expired entries are gone');
});

interface CapturedList {
  jid: string;
  payload: MusicListPayload;
}

function fakeMusicClient(captured: CapturedList[]): MusicClient {
  const builder = (jid: string): MusicMessageSender => {
    const self: MusicMessageSender = {
      text: () => self,
      list: (payload: MusicListPayload) => {
        captured.push({ jid, payload });
        return self;
      },
      audio: () => self,
      reply: () => self,
      then<TResult1 = void, TResult2 = never>(
        onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ): Promise<TResult1 | TResult2> {
        return Promise.resolve().then(onfulfilled, onrejected);
      },
    };
    return self;
  };
  return {
    waClient: { on: () => undefined, off: () => undefined },
    voip: undefined,
    isOpen: true,
    group: {
      metadata: async () => ({ participants: [] }),
      cachedMetadata: async () => ({ participants: [] }),
    },
    send: builder,
    botJid: () => '1555@s.whatsapp.net',
    botLid: () => '999@lid',
    pnToLid: async (jid: string) => jid,
    isVoipMediaAvailable: async () => false,
  };
}

const fakeDirectory: RadioDirectory = {
  async searchCountries(name: string) {
    const known = [
      { name: 'India', stationCount: 500 },
      { name: 'Netherlands', stationCount: 300 },
      { name: 'United States', stationCount: 12000 },
    ];
    return known.filter((c) => c.name.toLowerCase().includes(name.toLowerCase()));
  },
  async getCountries() {
    return [
      { name: 'India', stationCount: 500 },
      { name: 'Netherlands', stationCount: 300 },
    ];
  },
  async getStates(country: string) {
    return country === 'India'
      ? [
          { name: 'Maharashtra', stationCount: 80 },
          { name: 'Goa', stationCount: 12 },
        ]
      : [];
  },
  async searchStations(query) {
    if (query.name) return [station2];
    if (query.country === 'India') return [station1];
    return [];
  },
};

async function runRadio(
  text: string,
  client: MusicClient,
  cache: StationSelectionCache,
  replies: string[],
  groupJid: string
): Promise<void> {
  const registry = new CommandRegistry();
  registry.register(
    toBotCommand(createRadioCommand(fakeDirectory, cache), { client, prefix: '.' })
  );
  const parsed = registry.parse('.', text);
  assert.ok(parsed, `expected ${text} to parse`);
  await parsed.command.run({
    chatJid: groupJid,
    senderJid: '8485@lid',
    senderPhone: '919876543210',
    senderName: 'Tester',
    isGroup: true,
    args: parsed.args,
    raw: parsed.args.join(' '),
    prefix: '.',
    receivedAt: Date.now(),
    reply: async (replyText: string) => {
      replies.push(replyText);
    },
  });
}

test('radio browse flow: countries, city, stations, then play enqueues the stream', async () => {
  const groupJid = `radio-test-${Date.now()}@g.us`;
  const captured: CapturedList[] = [];
  const replies: string[] = [];
  const client = fakeMusicClient(captured);
  const cache = new StationSelectionCache();

  try {
    await runRadio('.radio', client, cache, replies, groupJid);
    const countriesList = captured[captured.length - 1]?.payload;
    assert.ok(countriesList);
    const countryRows = countriesList.sections?.[0]?.rows ?? [];
    assert.equal(countryRows[0]?.id, 'cmd:radio country India 1');
    assert.equal(countryRows[0]?.title, 'India');

    await runRadio('.radio country India 1', client, cache, replies, groupJid);
    const statesList = captured[captured.length - 1]?.payload;
    const stateRows = statesList?.sections?.[0]?.rows ?? [];
    assert.equal(stateRows[0]?.id, 'cmd:radio stations India - 1');
    assert.ok(stateRows.some((row) => row.id === 'cmd:radio stations India Maharashtra 1'));

    await runRadio('.radio stations India - 1', client, cache, replies, groupJid);
    const stationsList = captured[captured.length - 1]?.payload;
    const stationRows = stationsList?.sections?.[0]?.rows ?? [];
    const playRow = stationRows[0];
    assert.ok(playRow);
    assert.match(playRow.id ?? '', /^cmd:radio play /);
    assert.equal(playRow.title, 'Radio Mirchi 98.3 FM');

    const parts = (playRow.id ?? '').split(' ');
    await runRadio(`.radio play ${parts[2]} ${parts[3]}`, client, cache, replies, groupJid);

    const state = musicQueueManager.get(groupJid);
    assert.ok(state);
    const queued = state.queue.find((t) => t.source === 'radio');
    assert.ok(queued, 'radio track was enqueued');
    assert.equal(queued.url, station1.url);
    assert.equal(queued.durationSec, 0);
    assert.match(replies.join('\n'), /Radio Mirchi 98\.3 FM/);

    // The group loop sends a radio-specific player card: no loop buttons.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const radioCard = [...captured]
      .reverse()
      .find((entry) => entry.payload.title === '📻 Radio player');
    assert.ok(radioCard, 'radio player card was sent');
    const rowIds = (radioCard.payload.sections ?? []).flatMap((section) =>
      (section.rows ?? []).map((row) => row.id ?? '')
    );
    assert.equal(rowIds.some((id) => id.includes('loop')), false);
    assert.ok(rowIds.includes('cmd:radio'));
    assert.ok(rowIds.includes('cmd:togglepause'));
  } finally {
    await MusicPlayerService.stop(client, groupJid).catch(() => false);
    musicQueueManager.get(groupJid) &&
      musicQueueManager.resetPlayback(musicQueueManager.get(groupJid)!);
  }
});

test('typed .radio <country> opens that country city list', async () => {
  const groupJid = `radio-country-${Date.now()}@g.us`;
  const captured: CapturedList[] = [];
  const replies: string[] = [];
  const client = fakeMusicClient(captured);
  const cache = new StationSelectionCache();

  await runRadio('.radio India', client, cache, replies, groupJid);
  const list = captured[captured.length - 1]?.payload;
  assert.ok(list);
  assert.match(list.text ?? '', /India: pick a city/);
  const rows = list.sections?.[0]?.rows ?? [];
  assert.ok(rows.some((row) => row.title === 'Maharashtra'));
});

test('typed .radio <country> <city> lists stations for that place', async () => {
  const groupJid = `radio-city-${Date.now()}@g.us`;
  const captured: CapturedList[] = [];
  const replies: string[] = [];
  const client = fakeMusicClient(captured);
  const cache = new StationSelectionCache();

  await runRadio('.radio India Maharashtra', client, cache, replies, groupJid);
  const list = captured[captured.length - 1]?.payload;
  assert.ok(list);
  assert.match(list.text ?? '', /Maharashtra, India/);
  const rows = list.sections?.[0]?.rows ?? [];
  assert.equal(rows[0]?.title, 'Radio Mirchi 98.3 FM');
});

test('typed multi-word country still resolves (United States)', async () => {
  const groupJid = `radio-us-${Date.now()}@g.us`;
  const captured: CapturedList[] = [];
  const replies: string[] = [];
  const client = fakeMusicClient(captured);
  const cache = new StationSelectionCache();

  await runRadio('.radio United States', client, cache, replies, groupJid);
  const list = captured[captured.length - 1]?.payload;
  assert.ok(list);
  // getStates stub returns [] for non-India, so we land on the country page text.
  assert.match(list.text ?? '', /United States: pick a city/);
});

test('global loop=track repeats a mid-queue radio station until skipped', () => {
  const groupJid = `radio-loop-${Date.now()}@g.us`;
  const mq = musicQueueManager;
  mq.enqueuePlaylist(groupJid, 'Mixed', [
    {
      id: 'p1',
      title: 'Playlist Song 1',
      author: 'YouTube',
      url: 'https://youtu.be/p1',
      durationSec: 60,
      requestedBy: 'u',
      requestedByPhone: '111',
    },
  ]);
  mq.enqueue(
    groupJid,
    {
      id: 'radio-1',
      title: station1.name,
      author: 'Radio',
      url: station1.url,
      durationSec: 0,
      requestedBy: 'u',
      requestedByPhone: '111',
      source: 'radio',
    },
    true
  );

  const s = mq.get(groupJid)!;
  mq.setLoopMode(groupJid, 'track');

  const first = mq.advance(s);
  assert.ok(first);
  assert.equal(first.id, 'p1');

  // Not skipped: repeats the same track even mid-queue.
  const repeat = mq.advance(s);
  assert.ok(repeat);
  assert.equal(repeat.id, 'p1');

  // Skipped: moves on to the radio station and keeps it there.
  const station = mq.advance(s, { skipped: true });
  assert.ok(station);
  assert.equal(station.id, 'radio-1');
  assert.equal(station.source, 'radio');

  const stationAgain = mq.advance(s, { skipped: false });
  assert.ok(stationAgain);
  assert.equal(stationAgain.id, 'radio-1');

  const afterSkip = mq.advance(s, { skipped: true });
  assert.equal(afterSkip, null, 'skipping the last item ends playback even in track loop');
});

test('radio search by name lists matching stations', async () => {
  const groupJid = `radio-search-${Date.now()}@g.us`;
  const captured: CapturedList[] = [];
  const replies: string[] = [];
  const client = fakeMusicClient(captured);
  const cache = new StationSelectionCache();

  await runRadio('.radio search lofi', client, cache, replies, groupJid);
  const list = captured[captured.length - 1]?.payload;
  assert.ok(list);
  assert.match(list.text ?? '', /Results for "lofi"/);
  const rows = list.sections?.[0]?.rows ?? [];
  assert.equal(rows[0]?.title, 'LoFi Beats Radio');
});

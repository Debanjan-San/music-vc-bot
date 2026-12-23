import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TubepullResolver } from '../src/adapters/youtube/resolver.ts';
import type { YouTubeSource } from '../src/adapters/youtube/resolver.ts';

function source(overrides: Partial<YouTubeSource> = {}): YouTubeSource {
  return {
    search: async (query) => `https://www.youtube.com/watch?v=found-${query}`,
    info: async (url) => ({ title: `Title of ${url}`, durationSec: 123 }),
    ...overrides,
  };
}

test('searches when the query is not a URL', async () => {
  const resolver = new TubepullResolver(source());
  const track = await resolver.resolve('lofi beats');
  assert.equal(track.url, 'https://www.youtube.com/watch?v=found-lofi beats');
  assert.match(track.title, /lofi beats/);
  assert.equal(track.durationSec, 123);
});

test('keeps a URL as is and skips the search', async () => {
  let searched = false;
  const resolver = new TubepullResolver(
    source({
      search: async () => {
        searched = true;
        return 'nope';
      },
    })
  );
  const track = await resolver.resolve('https://youtu.be/abc123');
  assert.equal(searched, false);
  assert.equal(track.url, 'https://youtu.be/abc123');
});

test('falls back to the query when info is unavailable', async () => {
  const resolver = new TubepullResolver(
    source({
      search: async () => 'https://youtu.be/x',
      info: async () => null,
    })
  );
  const track = await resolver.resolve('unknown song');
  assert.equal(track.title, 'unknown song');
  assert.equal(track.durationSec, 0);
});

test('rejects an empty query', async () => {
  const resolver = new TubepullResolver(source());
  await assert.rejects(() => resolver.resolve('   '), /empty/);
});

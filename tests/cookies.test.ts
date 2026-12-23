import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_COOKIE_BYTES, validateYoutubeCookieFile } from '../src/core/youtube/cookies.ts';

const VALID = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret-sid',
  '.youtube.com\tTRUE\t/\tFALSE\t1893456000\tPREF\tpref-value',
  '#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tsapisid',
  '.example.com\tTRUE\t/\tFALSE\t0\tOTHER\tx',
].join('\n');

test('accepts a signed-in YouTube export and filters other domains', () => {
  const result = validateYoutubeCookieFile(VALID);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.summary.total, 3);
  assert.equal(result.summary.youtube, 3);
  assert.equal(result.summary.hasAuth, true);
  assert.deepEqual([...result.summary.domains].sort(), ['.google.com', '.youtube.com']);
  assert.equal(result.normalized.includes('.example.com'), false);
  assert.equal(result.normalized.includes('secret-sid'), true);
  assert.equal(result.normalized.includes('#HttpOnly_.google.com'), true);
});

test('handles CRLF exports', () => {
  const result = validateYoutubeCookieFile(VALID.replaceAll('\n', '\r\n'));
  assert.equal(result.ok, true);
});

test('deduplicates by domain, path and name with the last value winning', () => {
  const text = [
    '.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfirst',
    '.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecond',
  ].join('\n');
  const result = validateYoutubeCookieFile(text);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.summary.total, 1);
  assert.equal(result.normalized.includes('second'), true);
  assert.equal(result.normalized.includes('first'), false);
});

test('rejects empty, oversized and binary input', () => {
  const empty = validateYoutubeCookieFile('');
  assert.equal(empty.ok, false);
  const huge = validateYoutubeCookieFile('x'.repeat(MAX_COOKIE_BYTES + 1));
  assert.equal(huge.ok, false);
  if (!huge.ok) assert.match(huge.reason, /larger/);
  const binary = validateYoutubeCookieFile(`${VALID}\u0000`);
  assert.equal(binary.ok, false);
});

test('rejects files without YouTube cookies', () => {
  const result = validateYoutubeCookieFile('.example.com\tTRUE\t/\tFALSE\t0\tA\tb');
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /no youtube/);
});

test('rejects YouTube cookies without a login cookie', () => {
  const result = validateYoutubeCookieFile(
    '.youtube.com\tTRUE\t/\tTRUE\t0\tPREF\tvalue\n.youtube.com\tTRUE\t/\tTRUE\t0\tVISITOR_INFO1_LIVE\tv'
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /login cookie/);
});

test('rejects malformed lines only', () => {
  const result = validateYoutubeCookieFile('not a cookie\n# comment\n.youtube.com\tTRUE\t/');
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /no valid Netscape/);
});

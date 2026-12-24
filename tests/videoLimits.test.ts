import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSystemSpecs,
  videoProfileForSpecs,
  widthForHeight,
} from '../src/features/music/videoLimits.ts';
import { musicCommandDefinitions } from '../src/commands/music/index.ts';

test('low-spec machines get the smallest video profile', () => {
  const byCores = videoProfileForSpecs({ cores: 2, memGB: 16 });
  assert.equal(byCores.height, 240);
  assert.equal(byCores.fps, 15);
  assert.equal(byCores.maxDurationSec, 600);
  assert.equal(byCores.label, '240p15');

  const byMem = videoProfileForSpecs({ cores: 8, memGB: 1 });
  assert.equal(byMem.height, 240);
});

test('mid-spec machines get 360p24 with a 30 minute cap', () => {
  const byCores = videoProfileForSpecs({ cores: 4, memGB: 16 });
  assert.equal(byCores.height, 360);
  assert.equal(byCores.fps, 24);
  assert.equal(byCores.maxDurationSec, 1800);

  const byMem = videoProfileForSpecs({ cores: 8, memGB: 3 });
  assert.equal(byMem.height, 360);
});

test('strong machines get 480p24 with a 60 minute cap', () => {
  const profile = videoProfileForSpecs({ cores: 8, memGB: 16 });
  assert.equal(profile.height, 480);
  assert.equal(profile.fps, 24);
  assert.equal(profile.maxDurationSec, 3600);
  assert.equal(profile.label, '480p24');
  assert.equal(profile.allowVideo, true);
});

test('env overrides win over detection, off disables video', () => {
  const off = videoProfileForSpecs({ cores: 8, memGB: 16 }, { MUSIC_VIDEO: 'off' });
  assert.equal(off.allowVideo, false);

  const custom = videoProfileForSpecs(
    { cores: 8, memGB: 16 },
    { MUSIC_VIDEO_MAX_HEIGHT: '720', MUSIC_VIDEO_FPS: '30', MUSIC_VIDEO_MAX_SECONDS: '7200' }
  );
  assert.equal(custom.height, 720);
  assert.equal(custom.fps, 30);
  assert.equal(custom.maxDurationSec, 7200);
  assert.equal(custom.label, '720p30');

  const invalid = videoProfileForSpecs(
    { cores: 8, memGB: 16 },
    { MUSIC_VIDEO_MAX_HEIGHT: 'banana', MUSIC_VIDEO_FPS: '-3' }
  );
  assert.equal(invalid.height, 480);
  assert.equal(invalid.fps, 24);
});

test('widthForHeight gives even 16:9 widths', () => {
  assert.equal(widthForHeight(480), 854);
  assert.equal(widthForHeight(360) % 2, 0);
  assert.equal(widthForHeight(240) % 2, 0);
});

test('detectSystemSpecs always returns usable values', () => {
  const specs = detectSystemSpecs();
  assert.ok(specs.cores >= 1, 'cores detected');
  assert.ok(specs.memGB > 0, 'memory detected');
});

test('vcplayv command is registered with its aliases', () => {
  const defs = musicCommandDefinitions.map((d) => d.config);
  const vcplayv = defs.find((c) => c.name === 'vcplayv');
  assert.ok(vcplayv, 'vcplayv registered');
  assert.deepEqual([...(vcplayv.aliases ?? [])].sort(), ['playv', 'vplay']);
  assert.equal(vcplayv.category, 'music');

  const vcstop = defs.find((c) => c.name === 'vcstop');
  assert.ok(vcstop, 'vcstop registered');
});

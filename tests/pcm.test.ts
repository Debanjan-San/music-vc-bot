import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PcmFramer,
  VOIP_FRAME_BYTES,
  VOIP_FRAME_SAMPLES,
  applyVolume,
  clampVolume,
  durationMsForBytes,
  ffmpegPcmArgs,
  frameDurationMs,
} from '../src/core/music/pcm.ts';

function pcmBytes(samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * 4);
  samples.forEach((sample, index) => buffer.writeFloatLE(sample, index * 4));
  return buffer;
}

test('frame constants match the zapo voip feed', () => {
  assert.equal(VOIP_FRAME_SAMPLES, 320);
  assert.equal(VOIP_FRAME_BYTES, 1280);
  assert.equal(frameDurationMs(), 20);
  assert.equal(durationMsForBytes(VOIP_FRAME_BYTES), 20);
});

test('ffmpeg args decode to mono float32 at 16 kHz', () => {
  const args = ffmpegPcmArgs('song.webm');
  assert.deepEqual(args.slice(-8), ['-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1']);
});

test('framer yields whole frames across arbitrary chunk splits', () => {
  const samples = Array.from({ length: 800 }, (_, index) => index / 100);
  const bytes = pcmBytes(samples);
  const framer = new PcmFramer();
  const frames = [
    ...framer.push(bytes.subarray(0, 7)),
    ...framer.push(bytes.subarray(7, 1300)),
    ...framer.push(bytes.subarray(1300)),
  ];
  assert.equal(frames.length, 2);
  assert.equal(frames[0]?.length, 320);
  assert.ok(Math.abs((frames[0]?.[1] ?? 0) - 0.01) < 1e-6);
  assert.ok(Math.abs((frames[1]?.[0] ?? 0) - (samples[320] ?? 0)) < 1e-5);
  assert.equal(framer.pendingBytes, (800 - 640) * 4);
});

test('framer keeps leftover bytes until the next push', () => {
  const framer = new PcmFramer();
  const first = framer.push(pcmBytes([1, 2, 3]));
  assert.equal(first.length, 0);
  assert.equal(framer.pendingBytes, 12);
  const second = framer.push(pcmBytes(Array.from({ length: 317 }, () => 0)));
  assert.equal(second.length, 1);
  assert.equal(framer.pendingBytes, 0);
});

test('volume is clamped and applied in place', () => {
  assert.equal(clampVolume(50), 0.5);
  assert.equal(clampVolume(1), 0.1);
  assert.equal(clampVolume(500), 2);
  assert.equal(clampVolume(Number.NaN), 1);
  const frame = new Float32Array([0.5, -0.5]);
  applyVolume(frame, 2);
  assert.deepEqual([...frame], [1, -1]);
});

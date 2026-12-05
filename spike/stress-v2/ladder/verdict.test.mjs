// The ladder's step verdict on recorded window shapes: node --test spike/stress-v2/ladder/verdict.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInThisContext } from 'node:vm';

runInThisContext(readFileSync(new URL('verdict.js', import.meta.url), 'utf8'));
const verdict = globalThis.ladderVerdict;
const frameWindow = globalThis.frameWindow;
// 10 s windows on a 60 Hz display: 600 frames each.
const at60 = { intervalMs: 1000 / 60, measureMs: 10_000 };
const smooth = { count: 600, dropped: 0, maxMs: 17 };

test('a smooth window holds', () => {
  assert.equal(verdict({ ...at60, windows: [smooth] }).pass, true);
});

test('a window with no frames fails: a hidden page draws none and drops none', () => {
  const v = verdict({ ...at60, windows: [{ count: 0, dropped: 0, maxMs: 0 }] });
  assert.equal(v.pass, false);
  assert.deepEqual(v.reasons, ['frames cover 0% of the window']);
});

test('frames that stop part way fail', () => {
  assert.equal(verdict({ ...at60, windows: [{ count: 400, dropped: 2, maxMs: 17 }] }).pass, false);
});

test('a video step fails when the decoders drop, though the page draws smoothly', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [{ ...smooth, decoded: 600, decoderDropped: 30 }] });
  assert.equal(v.pass, false);
  assert.deepEqual(v.reasons, ['decoders dropped 5%']);
});

test('a video step fails when the decoders fall behind the streams', () => {
  const v = verdict({ ...at60, video: { streams: 4, fps: 30 }, windows: [{ ...smooth, decoded: 900, decoderDropped: 0 }] });
  assert.deepEqual(v.reasons, ["decoders delivered 75% of the stream's frames"]);
});

test('a video step holds when every stream decodes in time', () => {
  assert.equal(verdict({ ...at60, video: { streams: 4, fps: 30 }, windows: [{ ...smooth, decoded: 1199, decoderDropped: 2 }] }).pass, true);
});

test('two windows are pooled: a clean second window does not pass a step whose first stalled', () => {
  const stalled = { count: 560, dropped: 40, maxMs: 300 };
  const v = verdict({ ...at60, windows: [stalled, smooth] });
  assert.equal(v.pass, false);
  assert.equal(v.frames, 1160);
  assert.equal(v.worstMs, 300);
});

test('pooling dilutes a small miss in the first window', () => {
  const v = verdict({
    ...at60,
    windows: [
      { count: 590, dropped: 9, maxMs: 34 },
      { ...smooth, count: 599, dropped: 1 },
    ],
  });
  assert.equal(v.pass, true);
  assert.equal(v.droppedPct, 0.83);
});

test('a lost GPU context fails the step', () => {
  assert.deepEqual(verdict({ ...at60, windows: [smooth], lost: 'the WebGL context was lost' }).reasons, ['the WebGL context was lost']);
});

// Frame times as the monitor records them: n callbacks every `ms`, from a fixed clock.
const every = (n, ms) => Array.from({ length: n }, () => ms);
const recorded = (deltas, extra) => ({ ...frameWindow(deltas, 1000 / 60), deltas, ...extra });

test('the frame monitor counts a frame d ms after the last as round(d / interval) - 1 missed', () => {
  const w = frameWindow([...every(10, 1000 / 60), 50, 1000 / 30], 1000 / 60);
  assert.deepEqual(w, { count: 12, dropped: 3, maxMs: 50, stalls: 0, medianMs: 16.67 });
});

test("a page Chromium runs at the videos' 30 fps, with every decoded frame delivered, is throttled, not dropped", () => {
  // The MeLE with two 30 fps videos: 300 callbacks 33.3 ms apart in 10 s on a 60 Hz display, 600 of 600 frames decoded.
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 600, decoderDropped: 0 })] });
  assert.equal(v.pass, true);
  assert.deepEqual(v.reasons, []);
  assert.deepEqual(v.throttled, { fps: 30, displayDroppedPct: 50 });
  assert.equal(v.droppedPct, 0);
  assert.equal(v.coveragePct, 100);
});

test("a throttled page that misses a frame at the content's rate still drops", () => {
  const v = verdict({
    ...at60,
    video: { streams: 2, fps: 30 },
    windows: [recorded([...every(298, 1000 / 30), 2000 / 30], { decoded: 600, decoderDropped: 0 })],
  });
  assert.equal(v.pass, false);
  assert.deepEqual(v.reasons, ['a frame of 67 ms']);
});

test('half-rate frames with decoders that fall behind are drops, not throttling', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 450, decoderDropped: 0 })] });
  assert.equal(v.pass, false);
  assert.equal(v.throttled, undefined);
  assert.deepEqual(v.reasons, ['50% dropped', "decoders delivered 75% of the stream's frames"]);
});

test('60 fps video drawn at 30 fps is a drop: the content needs every refresh', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 60 }, windows: [recorded(every(300, 1000 / 30), { decoded: 1200, decoderDropped: 0 })] });
  assert.equal(v.pass, false);
  assert.equal(v.throttled, undefined);
  assert.deepEqual(v.reasons, ['50% dropped']);
});

test('a page at 36 fps on a 60 Hz display is dropping, not throttled, though its median frame is 33 ms', () => {
  // 16.67, 33.33, 33.33 ms over and over: 360 callbacks in 10 s, 40% of the refreshes missed.
  const deltas = Array.from({ length: 360 }, (_, i) => (i % 3 ? 1000 / 30 : 1000 / 60));
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(deltas, { decoded: 600, decoderDropped: 0 })] });
  assert.equal(v.throttled, undefined);
  assert.equal(v.droppedPct, 40);
  assert.equal(v.pass, false);
});

test('one video at half rate is a drop: Chromium throttles the page only for two or more', () => {
  const v = verdict({ ...at60, video: { streams: 1, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 300, decoderDropped: 0 })] });
  assert.equal(v.throttled, undefined);
  assert.equal(v.pass, false);
});

test('a throttled page holds with one frame per video short at the window edge', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 598, decoderDropped: 0 })] });
  assert.deepEqual(v.throttled, { fps: 30, displayDroppedPct: 50 });
  assert.equal(v.pass, true);
});

test('half-rate frames are not throttling when the decoders deliver 576 of 600 frames', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 576, decoderDropped: 0 })] });
  assert.equal(v.throttled, undefined);
  assert.equal(v.pass, false);
});

test('half-rate frames are not throttling when the decoders dropped any frame', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [recorded(every(300, 1000 / 30), { decoded: 600, decoderDropped: 6 })] });
  assert.equal(v.throttled, undefined);
  assert.equal(v.pass, false);
});

test('a video window without frame times is judged by its counts, not as throttled', () => {
  const v = verdict({ ...at60, video: { streams: 2, fps: 30 }, windows: [{ count: 300, dropped: 300, maxMs: 34, decoded: 600, decoderDropped: 0 }] });
  assert.equal(v.throttled, undefined);
  assert.deepEqual(v.reasons, ['50% dropped']);
});

// The ladder's step verdict on recorded window shapes: node --test spike/stress-v2/ladder/verdict.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInThisContext } from 'node:vm';

runInThisContext(readFileSync(new URL('verdict.js', import.meta.url), 'utf8'));
const verdict = globalThis.ladderVerdict;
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

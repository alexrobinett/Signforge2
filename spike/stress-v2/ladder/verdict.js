// Frames as the player's frame monitor counts them (packages/player/src/main.ts): a frame d ms after the one before
// misses round(d / interval) - 1.
//
//   frameWindow(deltas, intervalMs) -> { count, dropped, maxMs, stalls, medianMs }
globalThis.frameWindow = (deltas, intervalMs) => {
  const sorted = deltas.slice().sort((a, b) => a - b);
  return {
    count: deltas.length,
    dropped: deltas.reduce((a, d) => a + Math.max(0, Math.round(d / intervalMs) - 1), 0),
    maxMs: Math.round(Math.max(0, ...deltas)),
    stalls: deltas.filter((d) => d > 50).length,
    medianMs: sorted.length ? Number(sorted[sorted.length >> 1].toFixed(2)) : null,
  };
};

// Whether a ladder step held: one verdict over every window measured for it (a step that misses is measured once more,
// and both windows are pooled, so a second window never passes a step alone).
//
//   ladderVerdict({ windows, intervalMs, measureMs, video, lost }) -> { pass, reasons, throttled?, ...totals }
//
// windows:    [{ count, dropped, maxMs, medianMs?, deltas?, decoded?, decoderDropped? }]: frames as frameWindow counts
//             them with each frame's time apart, and the decoders' counts over the same window (getVideoPlaybackQuality)
//             on a video step.
// intervalMs: the display's frame interval; measureMs: one window's length.
// video:      { streams, fps } on a video step: how many decoders run and at what rate.
// lost:       why the GPU context or device was lost during the step, if it was.
//
// A step holds when the frames cover at least 95% of the windows' time (a hidden page or a stalled renderer draws
// none, and none dropped is not a pass), at most 1% are dropped and none is over 50 ms; on a video step, when the
// decoders drop at most 1% and decode at least 95% of the frames their streams hold.
//
// Throttled: with two or more videos slower than the display, Chromium runs the whole page at the videos' rate. When at
// most 1% of each window's frames come sooner than the content's interval (a page that sometimes draws at the display's
// rate is dropping, not throttled), and the decoders delivered every frame (none dropped, at most one per video per
// window short of the streams' frames, for the window's edges), the frames are counted at the content's interval, so a
// frame missed at that rate is still a drop, and `throttled` keeps the rate and the display's own count. A window without
// frame times shows no pacing, so it is never throttled.
globalThis.ladderVerdict = ({ windows, intervalMs, measureMs, video, lost }) => {
  const sum = (ws, k) => ws.reduce((a, w) => a + (w[k] ?? 0), 0);
  const r = { reasons: [] };
  let delivered = false;
  if (video) {
    const decoded = sum(windows, 'decoded');
    const decoderDropped = sum(windows, 'decoderDropped');
    const want = (windows.length * video.streams * video.fps * measureMs) / 1000;
    Object.assign(r, {
      videoDecoded: decoded,
      videoDropped: decoderDropped,
      videoDroppedPct: Number(((100 * decoderDropped) / Math.max(1, decoded)).toFixed(2)),
      videoCoveragePct: Number(((100 * decoded) / want).toFixed(1)),
    });
    delivered = decoderDropped === 0 && decoded >= want - windows.length * video.streams;
  }
  const contentMs = video && 1000 / video.fps;
  const paced = (w) => w.deltas !== undefined && w.deltas.filter((d) => d < 0.75 * contentMs).length <= 0.01 * w.deltas.length;
  const throttled = delivered && video.streams >= 2 && contentMs > 1.5 * intervalMs && windows.every(paced);
  const frameMs = throttled ? contentMs : intervalMs;
  const counted = throttled ? windows.map((w) => frameWindow(w.deltas, contentMs)) : windows;
  const pctOf = (ws) => Number(((100 * sum(ws, 'dropped')) / Math.max(1, sum(ws, 'count') + sum(ws, 'dropped'))).toFixed(2));
  const count = sum(counted, 'count');
  const dropped = sum(counted, 'dropped');
  const worstMs = Math.max(0, ...windows.map((w) => w.maxMs));
  const expected = (windows.length * measureMs) / frameMs;
  Object.assign(r, {
    frames: count,
    dropped,
    droppedPct: pctOf(counted),
    worstMs,
    coveragePct: Number(((100 * (count + dropped)) / expected).toFixed(1)),
  });
  if (throttled) r.throttled = { fps: video.fps, displayDroppedPct: pctOf(windows) };
  if (r.coveragePct < 95) r.reasons.push(`frames cover ${r.coveragePct}% of the window`);
  if (r.droppedPct > 1) r.reasons.push(`${r.droppedPct}% dropped`);
  if (worstMs > 50) r.reasons.push(`a frame of ${worstMs} ms`);
  if (video) {
    if (r.videoDroppedPct > 1) r.reasons.push(`decoders dropped ${r.videoDroppedPct}%`);
    if (r.videoCoveragePct < 95) r.reasons.push(`decoders delivered ${r.videoCoveragePct}% of the stream's frames`);
  }
  if (lost) r.reasons.push(lost);
  r.pass = r.reasons.length === 0;
  return r;
};

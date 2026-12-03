// Whether a ladder step held: one verdict over every window measured for it (a step that misses is measured once more,
// and both windows are pooled, so a second window never passes a step alone).
//
//   ladderVerdict({ windows, intervalMs, measureMs, video, lost }) -> { pass, reasons, ...totals }
//
// windows:    [{ count, dropped, maxMs, decoded?, decoderDropped? }]: frames as the frame monitor counts them, and the
//             decoders' counts over the same window (getVideoPlaybackQuality) on a video step.
// intervalMs: the display's frame interval; measureMs: one window's length.
// video:      { streams, fps } on a video step: how many decoders run and at what rate.
// lost:       why the GPU context or device was lost during the step, if it was.
//
// A step holds when the frames cover at least 95% of the windows' time (a hidden page or a stalled renderer draws
// none, and none dropped is not a pass), at most 1% are dropped and none is over 50 ms; on a video step, when the
// decoders drop at most 1% and decode at least 95% of the frames their streams hold.
globalThis.ladderVerdict = ({ windows, intervalMs, measureMs, video, lost }) => {
  const sum = (k) => windows.reduce((a, w) => a + (w[k] ?? 0), 0);
  const count = sum('count');
  const dropped = sum('dropped');
  const worstMs = Math.max(0, ...windows.map((w) => w.maxMs));
  const expected = (windows.length * measureMs) / intervalMs;
  const r = {
    frames: count,
    dropped,
    droppedPct: Number(((100 * dropped) / Math.max(1, count + dropped)).toFixed(2)),
    worstMs,
    coveragePct: Number(((100 * (count + dropped)) / expected).toFixed(1)),
    reasons: [],
  };
  if (r.coveragePct < 95) r.reasons.push(`frames cover ${r.coveragePct}% of the window`);
  if (r.droppedPct > 1) r.reasons.push(`${r.droppedPct}% dropped`);
  if (worstMs > 50) r.reasons.push(`a frame of ${worstMs} ms`);
  if (video) {
    const decoded = sum('decoded');
    const decoderDropped = sum('decoderDropped');
    const want = (windows.length * video.streams * video.fps * measureMs) / 1000;
    Object.assign(r, {
      videoDecoded: decoded,
      videoDropped: decoderDropped,
      videoDroppedPct: Number(((100 * decoderDropped) / Math.max(1, decoded)).toFixed(2)),
      videoCoveragePct: Number(((100 * decoded) / want).toFixed(1)),
    });
    if (r.videoDroppedPct > 1) r.reasons.push(`decoders dropped ${r.videoDroppedPct}%`);
    if (r.videoCoveragePct < 95) r.reasons.push(`decoders delivered ${r.videoCoveragePct}% of the stream's frames`);
  }
  if (lost) r.reasons.push(lost);
  r.pass = r.reasons.length === 0;
  return r;
};

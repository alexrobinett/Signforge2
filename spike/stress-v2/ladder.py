#!/usr/bin/env python3
"""Climb the capacity ladder (ladder/index.html) on the kiosk's page and report each track's score.

  ladder.py [--tracks photo,video,canvas2d,webgl,webgpu,html,hdr] [--codecs h264-2160p30,...]
            [--settle 4] [--measure 10] [--page URL] [--ssh root@device] [--size WxH] [--all] [--out ladder.jsonl]

It takes the kiosk's page (the player on :8090) over CDP, as device/pi/isolate.py does, loads the ladder there once per
track (and per codec for the video wall), waits for the page to finish, and puts the kiosk back on its URL at the end.
The page measures (ladder/verdict.js says when a step holds); a track's score is the last step that held, "≥" when
it held the top step. The HDR track runs every step. DevTools' Media domain names the decoder each video played on.

Hold signforge-supervisor and signforge-soak off for the run (README, How to run); it refuses to start while they
run: the ladder page does not beat the supervisor's /alive, so it restarts the kiosk 30 s into a run, and the soak
logger zeroes the counters.

SF_CDP is where DevTools listens (127.0.0.1:9222). Each step records the output's mode as the compositor has it
(wlr-randr), read on the device itself or, from a Mac, over --ssh <device> after `ssh -L 9222:127.0.0.1:9222 <device>`:
a supervisor or a hotplug that changes the mode mid-run shows there. One run measures one output mode: run it again after changing it.
On a desktop, --size draws the page at that size at a device pixel ratio of 1, whatever the window, for a reference run;
the display's own refresh rate still sets the frame budget.
"""
import argparse, json, statistics, sys, time
from cdp import Page
from host import HOLD_OFF, MODE_SH, parse_mode, run_sh, spoilers_running

TRACKS = ["photo", "video", "canvas2d", "webgl", "webgpu", "html", "hdr"]
CODECS = ["h264-1080p30", "h264-1080p60", "h264-2160p30", "h264-2160p60", "hevc-2160p30", "hevc-2160p60", "av1-2160p30", "av1-2160p60"]
STEPS = {"photo": 7, "video": 6, "canvas2d": 6, "webgl": 7, "webgpu": 7, "html": 7, "hdr": 6}
LOST = (ConnectionError, OSError)


def short(n):
    return n if not isinstance(n, (int, float)) else f"{n / 1e6:g}M" if n >= 1e6 else f"{n / 1e3:g}k" if n >= 1e3 else str(n)


def score_text(r):
    """A run's score as the summary prints it."""
    if r["state"] in ("unsupported", "error"):
        return r["state"]
    results = r.get("results", [])
    # A throttled step held at its videos' rate, not the display's: the score says so.
    slow = [x for x in results if x["pass"] and x.get("throttled")]
    if r["track"] == "hdr":
        held = f"{sum(x['pass'] for x in results)}/{len(results)} held"
        return held + (" (" + ", ".join(f"{x['step']} throttled to {x['throttled']['fps']} fps" for x in slow) + ")" if slow else "")
    rate = f" (throttled to {slow[0]['throttled']['fps']} fps from {short(slow[0]['step'])})" if slow else ""
    if r.get("options", {}).get("all"):
        score = f", score {short(r['score'])}" if r.get("score") is not None else ""
        return f"{sum(x['pass'] for x in results)}/{len(results)} held{score}{rate}"
    if r.get("score") is None:
        return "0"
    # Held every step up to the top: the box's capacity is at least that, not that.
    top = r.get("steps", [None])[-1]
    text = f"≥{short(r['score'])}" if r["score"] == top and all(x["pass"] for x in results) else short(r["score"])
    return text + rate


def step_text(r):
    """A step's verdict as the summary prints it: a page Chromium ran at its videos' rate is throttled, not dropped."""
    if not r["pass"]:
        return "FAIL: " + "; ".join(r["reasons"])
    if r.get("throttled"):
        t = r["throttled"]
        return f"throttled: the page ran at {t['fps']} fps ({t['displayDroppedPct']:g}% dropped at the display's rate), every decoded frame delivered"
    return "pass"


def decoders(events):
    """The decoder each media player these events created used: [{decoder, platform, codec}] (platform: hardware,
    through the OS). The codec tells the HDR track's players apart, whose decoders may share one name. A player the
    events did not create is the last track's, reporting late. Chrome 158 announces each player alone
    (Media.playerCreated); older Chromes announce a list (Media.playersCreated)."""
    by, ours = {}, set()
    for e in events:
        if e["method"] == "Media.playerCreated":
            ours.add(e["params"]["player"]["playerId"])
        if e["method"] == "Media.playersCreated":
            ours.update(e["params"]["players"])
        if e["method"] != "Media.playerPropertiesChanged" or e["params"]["playerId"] not in ours:
            continue
        props = {x["name"]: x["value"] for x in e["params"]["properties"]}
        d = by.setdefault(e["params"]["playerId"], {})
        if "kVideoDecoderName" in props:
            d["decoder"] = props["kVideoDecoderName"]
        if "kIsPlatformVideoDecoder" in props:
            d["platform"] = props["kIsPlatformVideoDecoder"] in (True, "true")
        if "kVideoTracks" in props:
            # A JSON list of the player's video tracks: [{"codec": "hevc", "profile": "hevc main 10", ...}].
            d["codec"] = ", ".join(t.get("codec", "?") for t in json.loads(props["kVideoTracks"]))
    return [d for d in by.values() if "decoder" in d]


def climb(p, url, track, timeout, ssh):
    """The page's __ladder once it has finished, with the decoders it used and the output mode per step."""
    # A blank page between tracks, so the last track's GPU context is gone before this one measures.
    p.call("Page.navigate", url="about:blank")
    time.sleep(3)
    # The last track's players report their teardown here and later; decoders() keeps only the players this track creates.
    p.drain()
    p.call("Page.navigate", url=url)
    time.sleep(2)
    end = time.time() + timeout
    last, events, modes = {"track": track, "results": []}, [], []
    while time.time() < end:
        try:
            s = json.loads(p.ev("window.__ladder ? JSON.stringify(window.__ladder) : 'null'") or "null")
        except RuntimeError:
            s = None
        events += p.drain()
        if s:
            # Over ssh from a Mac, or here on the device; on a desktop there is no wlr-randr and the mode stays None.
            while len(modes) < len(s["results"]):
                out, err = run_sh(MODE_SH, ssh, timeout=15)
                modes.append(parse_mode(out) or err)
            last = s
            if s["state"] in ("done", "unsupported", "error"):
                break
        time.sleep(2)
    else:
        last = {**last, "state": "error", "reason": f"not finished within {timeout:.0f} s, at step {last.get('step')}"}
    for r, m in zip(last.get("results", []), modes):
        r["outputMode"] = m
    return {**last, "decoders": decoders(events)}


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--tracks", default=",".join(TRACKS))
    a.add_argument("--codecs", default=",".join(CODECS))
    a.add_argument("--settle", type=float, default=4)
    a.add_argument("--measure", type=float, default=10)
    a.add_argument("--page", default="http://127.0.0.1:8090/content/ladder/index.html")
    a.add_argument("--ssh", help="the device, for its output mode (wlr-randr) at every step")
    a.add_argument("--out", default="ladder.jsonl")
    a.add_argument("--size", help="WxH: draw at this size, DPR 1 (a desktop reference run)")
    a.add_argument("--all", action="store_true", help="measure every step, past the first miss")
    args = a.parse_args()
    tracks = args.tracks.split(",")
    unknown = [t for t in tracks if t not in TRACKS]
    if unknown:
        sys.exit(f"ladder.py: no track {', '.join(unknown)}; the tracks are {', '.join(TRACKS)}")
    options = {k: getattr(args, k) for k in ("settle", "measure", "all", "size", "ssh", "page")}
    running = spoilers_running(args.ssh)
    if running:
        sys.exit(f"ladder.py: {', '.join(running)} running; hold them off for the run as root: {HOLD_OFF}")

    try:
        p = Page(":8090/")
    except StopIteration:
        sys.exit("ladder.py: no page on :8090 in DevTools: is the kiosk up (a run that died may have left it on about:blank)?")
    back = p.ev("location.href")
    p.call("Media.enable")
    if args.size:
        w, h = (int(x) for x in args.size.split("x"))
        p.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
    runs = []
    try:
        for track in tracks:
            for codec in args.codecs.split(",") if track == "video" else [None]:
                url = (f"{args.page}?track={track}&settle={args.settle:g}&measure={args.measure:g}" + (f"&codec={codec}" if codec else "")
                       + ("&all=1" if args.all else ""))
                try:
                    s = climb(p, url, track, (args.settle + 2 * args.measure + 15) * STEPS[track] + 90, args.ssh)
                except LOST as e:
                    # The kiosk restarted (the supervisor, if it is running) or Chromium went away: say so and stop.
                    s = {"track": track, "codec": codec, "state": "error", "reason": f"lost the page: {e}", "results": []}
                runs.append(s)
                with open(args.out, "a") as fh:
                    fh.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S"), "runOptions": options, **s}) + "\n")
                print(f"\n{track}{' ' + codec if codec else ''}: {s['state']}{' (' + s['reason'] + ')' if s.get('reason') else ''}"
                      f"  frame {s.get('info', {}).get('frameIntervalMs')} ms", flush=True)
                for r in s.get("results", []):
                    video = f"  decoders {r['videoDropped']}/{r['videoDecoded']} dropped" if "videoDecoded" in r else ""
                    median = r["windows"][0].get("medianMs")
                    print(f"  {short(r['step']):>14}  frames {r['frames']:5d}  {r['droppedPct']:6.2f}%  worst {r['worstMs']:4d} ms  median {median} ms"
                          f"  entering {r['enterDroppedPct']:.2f}%"
                          f"  windows {len(r['windows'])}  {r['screen']}{' ' + str(r['outputMode']) if r.get('outputMode') else ''}{video}"
                          f"  {step_text(r)}", flush=True)
                if s.get("decoders"):
                    print("  decoders: " + ", ".join(sorted({f"{d.get('codec', '?')} on {d['decoder']} ({'platform' if d.get('platform') else 'software'})"
                                                             for d in s["decoders"]})), flush=True)
                if s.get("reason", "").startswith("lost the page"):
                    raise ConnectionError(s["reason"])
    except LOST:
        pass
    finally:
        # Put the kiosk back, if it is still there to put back; never let this hide what was measured.
        try:
            if args.size:
                p.call("Emulation.clearDeviceMetricsOverride")
            p.call("Page.navigate", url=back)
        except (*LOST, RuntimeError) as e:
            print(f"could not put the kiosk back on {back}: {e}", file=sys.stderr)

    info = next((r["info"] for r in runs if r.get("info")), {})
    print(f"\nscreen {info.get('screen')} (viewport {info.get('viewport')}, dpr {info.get('dpr')})")
    print(f"browser {info.get('ua')}")
    intervals = [r["info"]["frameIntervalMs"] for r in runs if r.get("info", {}).get("frameIntervalMs")]
    if intervals:
        mid = statistics.median(intervals)
        odd = [f"{r['track']}{' ' + r['codec'] if r.get('codec') else ''} {r['info']['frameIntervalMs']} ms" for r in runs
               if r.get("info", {}).get("frameIntervalMs") and abs(r["info"]["frameIntervalMs"] - mid) > 0.1 * mid]
        print(f"frame interval {mid} ms (median of tracks)" + (f"; DIFFERENT, so not comparable: {', '.join(odd)}" if odd else ""))
    for r in runs:
        extra = {k: v for k, v in r.get("info", {}).items() if k in ("renderer", "adapter", "api", "decode", "probe")}
        if extra:
            print(f"{r['track']}{' ' + r['codec'] if r.get('codec') else ''}: {json.dumps(extra)}")
    print("SCORE " + " | ".join(f"{r['track']}{' ' + r['codec'] if r.get('codec') else ''} {score_text(r)}" for r in runs))


if __name__ == "__main__":
    main()

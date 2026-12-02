#!/usr/bin/env python3
"""Climb the capacity ladder (ladder/index.html) on the kiosk's page and report each track's score.

  ladder.py [--tracks photo,video,canvas2d,webgl,webgpu,html,hdr] [--codecs h264-2160p30,...]
            [--settle 4] [--measure 10] [--page URL] [--out ladder.jsonl]

It takes the kiosk's page (the player on :8090) over CDP, as device/pi/isolate.py does, loads the ladder there once per
track (and per codec for the video wall), waits for the page to finish, and puts the kiosk back on its URL at the end.
The page does the measuring, counting frames as the player does; a step passes with at most 1% dropped and no frame
over 50 ms (a step that misses is measured again, and fails only if both windows miss), and a track's score is the
last step that passed. The HDR track runs every step and reports its probe.

SF_CDP is where DevTools listens (127.0.0.1:9222). From a Mac: `ssh -L 9222:127.0.0.1:9222 <device>` first.
One run measures one output mode: run it again after changing the mode (1080p, 4K, portrait). On a desktop, --size
draws the page at that size at a device pixel ratio of 1 (DevTools' device metrics), whatever the window, for a
reference run at 1920x1080 or 3840x2160; the display's own refresh rate still sets the frame budget.
"""
import argparse, json, sys, time
from cdp import Page

TRACKS = ["photo", "video", "canvas2d", "webgl", "webgpu", "html", "hdr"]
CODECS = ["h264-1080p30", "h264-1080p60", "h264-2160p30", "h264-2160p60", "hevc-2160p30", "hevc-2160p60", "av1-2160p30", "av1-2160p60"]
STEPS = {"photo": 7, "video": 6, "canvas2d": 6, "webgl": 7, "webgpu": 7, "html": 7, "hdr": 6}


def short(n):
    return n if not isinstance(n, (int, float)) else f"{n / 1e6:g}M" if n >= 1e6 else f"{n / 1e3:g}k" if n >= 1e3 else str(n)


def climb(p, url, track, timeout):
    # A blank page between tracks, so the last track's GPU context is gone before this one measures.
    p.call("Page.navigate", url="about:blank")
    time.sleep(3)
    p.call("Page.navigate", url=url)
    time.sleep(2)
    end = time.time() + timeout
    last = {"track": track, "results": []}
    while time.time() < end:
        try:
            s = json.loads(p.ev("window.__ladder ? JSON.stringify(window.__ladder) : 'null'") or "null")
        except RuntimeError:
            s = None
        if s and s["state"] in ("done", "unsupported", "error"):
            return s
        last = s or last
        time.sleep(2)
    # What it measured before it stalled, and the step it stalled on.
    return {**last, "state": "error", "reason": f"not finished within {timeout:.0f} s, at step {last.get('step')}"}


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--tracks", default=",".join(TRACKS))
    a.add_argument("--codecs", default=",".join(CODECS))
    a.add_argument("--settle", type=float, default=4)
    a.add_argument("--measure", type=float, default=10)
    a.add_argument("--page", default="http://127.0.0.1:8090/content/ladder/index.html")
    a.add_argument("--out", default="ladder.jsonl")
    a.add_argument("--size", help="WxH: draw at this size, DPR 1 (a desktop reference run)")
    a.add_argument("--all", action="store_true", help="measure every step, past the first miss")
    args = a.parse_args()
    tracks = args.tracks.split(",")
    unknown = [t for t in tracks if t not in TRACKS]
    if unknown:
        sys.exit(f"ladder.py: no track {', '.join(unknown)}; the tracks are {', '.join(TRACKS)}")

    p = Page(":8090/")
    back = p.ev("location.href")
    if args.size:
        w, h = (int(x) for x in args.size.split("x"))
        p.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
    runs = []
    try:
        for track in tracks:
            for codec in args.codecs.split(",") if track == "video" else [None]:
                url = (f"{args.page}?track={track}&settle={args.settle:g}&measure={args.measure:g}" + (f"&codec={codec}" if codec else "")
                       + ("&all=1" if args.all else ""))
                s = climb(p, url, track, (args.settle + args.measure + 15) * STEPS[track] + 90)
                runs.append(s)
                with open(args.out, "a") as fh:
                    fh.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S"), **s}) + "\n")
                print(f"\n{track}{' ' + codec if codec else ''}: {s['state']}{' (' + s['reason'] + ')' if s.get('reason') else ''}", flush=True)
                for r in s.get("results", []):
                    video = f"  video {r['videoDropped']}/{r['videoDecoded']} dropped" if "videoDecoded" in r else ""
                    again = r.get("again")
                    again = f"  again {again['droppedPct']:.2f}% worst {again['worstMs']} ms" if again else ""
                    print(f"  {short(r['step']):>14}  {r['droppedPct']:6.2f}%  worst {r['worstMs']:4d} ms  median {r.get('medianMs')} ms  stalls {r['stalls']:3d}"
                          f"  entering {r['enterDroppedPct']:6.2f}%{video}{again}  {'pass' if r['pass'] else 'FAIL'}", flush=True)
    finally:
        if args.size:
            p.call("Emulation.clearDeviceMetricsOverride")
        p.call("Page.navigate", url=back)

    info = next((r["info"] for r in runs if r.get("info")), {})
    print(f"\nscreen {info.get('screen')} (viewport {info.get('viewport')}, dpr {info.get('dpr')}), frame {info.get('frameIntervalMs')} ms")
    print(f"browser {info.get('ua')}")
    for r in runs:
        extra = {k: v for k, v in r.get("info", {}).items() if k in ("renderer", "adapter", "api", "decode", "probe")}
        if extra:
            print(f"{r['track']}{' ' + r['codec'] if r.get('codec') else ''}: {json.dumps(extra)}")
    score = lambda r: ("unsupported" if r["state"] == "unsupported" else "error" if r["state"] == "error" else
                       f"{sum(x['pass'] for x in r['results'])}/{len(r['results'])} held" if r["track"] == "hdr" else short(r["score"] or 0))
    print("SCORE " + " | ".join(f"{r['track']}{' ' + r['codec'] if r.get('codec') else ''} {score(r)}" for r in runs))


if __name__ == "__main__":
    main()

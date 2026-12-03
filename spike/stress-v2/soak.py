#!/usr/bin/env python3
"""Play the torture playlist for hours and log whether the box throttles, and whether drops follow.

  soak.py [--hours 2] [--every 5] [--url PLAYER_URL] [--ssh root@device] [--out soak.jsonl]

Every `every` seconds it reads and zeroes the player's frame counters (__sf, as device/pi/soak.py does), and reads the
device's sensors: CPU package temperature, each core's clock and load, Intel's thermal throttle counters, the i915 GPU's
clock, maximum and busy share, or on a Pi vcgencmd's temperature, clocks and throttle flags; Chromium's memory; and the
output's mode. One JSON line a sample. At the end, or on Ctrl-C, it prints a summary: were the clocks held back (busy
cores or a busy GPU under 75% of their maximum: on a 6 W N100 or N5100 the power limit, PL1, does this without any
thermal counter moving), from when, the drops before and after, thermal events apart, and kiosk restarts.

Hold signforge-soak (the old logger zeroes the counters every minute) and signforge-supervisor (its mode watch sets
the output back to its own mode, 4K on the N100 rig, and its watchdog restarts a kiosk whose page does not beat) off
for the run (README, How to run); it refuses to start while they run. A kiosk restart is still logged as an event,
and the soak reloads --url after it.

--url loads the player there first (for example http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./content/stress-v2);
without it the kiosk's page plays what it plays. --ssh reads the sensors on that host, for a run from a Mac through
`ssh -L 9222:127.0.0.1:9222 <device>` (SF_CDP sets the DevTools address); without it they are read on this machine.
"""
import argparse, json, signal, sys, time
from cdp import Page
from host import HOLD_OFF, MODE_SH, parse_mode, run_sh, spoilers_running

# A busy core or GPU below this share of its maximum clock counts as held back, by power (PL1) or heat. Below 100%
# because the all-core turbo sits under the single-core maximum (cpuinfo_max_freq) on these chips.
LIMIT = 0.75
BUSY = 0.5

# One shell round trip per sample, the same on every box; a source the box lacks prints nothing.
SENSORS = r"""
[ -r /proc/uptime ] && echo "uptime $(cut -d' ' -f1 /proc/uptime)"
for z in /sys/class/thermal/thermal_zone*; do [ -r $z/temp ] && echo "zone $(cat $z/type) $(cat $z/temp)"; done
for c in /sys/devices/system/cpu/cpu[0-9]*; do f=$c/cpufreq/scaling_cur_freq; [ -r $f ] && echo "cpufreq ${c##*cpu} $(cat $f)"; done
[ -r /proc/stat ] && grep '^cpu[0-9]' /proc/stat | sed 's/^/stat /'
f=/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq; [ -r $f ] && echo "cpumax $(cat $f)"
for f in /sys/devices/system/cpu/cpu[0-9]*/thermal_throttle/package_throttle_count; do [ -r $f ] && echo "pkgthrottle $(cat $f)"; done
for f in /sys/devices/system/cpu/cpu[0-9]*/thermal_throttle/core_throttle_count; do [ -r $f ] && echo "corethrottle $(cat $f)"; done
for d in /sys/class/drm/card[0-9]; do
  [ -r $d/gt_cur_freq_mhz ] || continue
  echo "gpufreq $(cat $d/gt_cur_freq_mhz)"
  for m in $d/gt_RP0_freq_mhz $d/gt_max_freq_mhz; do [ -r $m ] && echo "gpumax $(cat $m)" && break; done
  for r in $d/gt/gt0/rc6_residency_ms $d/power/rc6_residency_ms; do [ -r $r ] && echo "gpurc6 $(cat $r)" && break; done
  break
done
if command -v vcgencmd >/dev/null; then
  echo "pi $(vcgencmd measure_temp) $(vcgencmd measure_clock arm) $(vcgencmd measure_clock v3d) $(vcgencmd get_throttled)"
fi
ps -eo rss=,comm= | awk 'tolower($2) ~ /chrom/ {s += $1; n++} END {if (n) print "chromium", s, n}'
awk '/MemAvailable/ {print "memavail", $2}' /proc/meminfo 2>/dev/null
""" + MODE_SH

PLAYER = ("(() => { const s = {spot: __sf.spot, played: __sf.played, skipped: __sf.skipped, frames: __sf.frames,"
          " byPhase: __sf.byPhase, stalls: __sf.stalls.length, heap: __sf.heapMb, err: __sf.lastError,"
          " up: Math.round(performance.now() / 1000), screen: `${screen.width}x${screen.height}@${devicePixelRatio}`};"
          " __sf.frames = {count: 0, dropped: 0, maxMs: 0}; __sf.byPhase = {}; __sf.stalls.length = 0; return JSON.stringify(s); })()")


def parse_sensors(text):
    """The sensor script's output as one flat record; a reading the box does not have is left out."""
    out, cores, stat, pkg, core = {}, {}, {}, [], []
    for line in text.splitlines():
        f = line.split()
        if not f:
            continue
        # A sensor that answers half a line (vcgencmd without /dev/vchiq, a file read mid-update) is left out of this
        # sample: it must not end a two-hour soak.
        try:
            if f[0] == "uptime":
                out["uptimeS"] = float(f[1])
            elif f[0] == "zone":
                c = int(f[2]) / 1000
                # Intel's package sensor when there is one, else the hottest zone (the Pi's cpu-thermal, an x86 acpitz).
                if f[1] == "x86_pkg_temp":
                    out["cpuTempC"], out["tempSource"] = c, "x86_pkg_temp"
                elif out.get("tempSource") != "x86_pkg_temp" and c > out.get("cpuTempC", -1):
                    out["cpuTempC"], out["tempSource"] = c, f[1]
            elif f[0] == "cpufreq":
                cores[f[1]] = int(f[2]) // 1000
            elif f[0] == "stat":
                # cpuN user nice system idle iowait irq softirq steal: idle and iowait are not busy.
                v = [int(x) for x in f[2:10]]
                stat[f[1][3:]] = [sum(v) - v[3] - v[4], sum(v)]
            elif f[0] == "cpumax":
                out["cpuMaxMhz"] = int(f[1]) // 1000
            elif f[0] == "pkgthrottle":
                pkg.append(int(f[1]))
            elif f[0] == "corethrottle":
                core.append(int(f[1]))
            elif f[0] == "gpufreq":
                out["gpuMhz"] = int(f[1])
            elif f[0] == "gpumax":
                out["gpuMaxMhz"] = int(f[1])
            elif f[0] == "gpurc6":
                out["gpuRc6Ms"] = int(f[1])
            elif f[0] == "pi":
                kv = dict(x.split("=", 1) for x in f[1:] if "=" in x)
                if "throttled" in kv:
                    out["piThrottled"] = kv["throttled"]
                clocks = [int(x.split("=")[1]) // 1_000_000 for x in f[1:] if x.startswith("frequency(")]
                if len(clocks) == 2:
                    out["armMhz"], out["gpuMhz"] = clocks
                out["cpuTempC"], out["tempSource"] = float(kv["temp"].rstrip("'C")), "vcgencmd"
            elif f[0] == "chromium":
                out["chromiumRssMb"], out["chromiumProcs"] = round(int(f[1]) / 1024), int(f[2])
            elif f[0] == "memavail":
                out["memAvailableMb"] = round(int(f[1]) / 1024)
        except (ValueError, IndexError, KeyError):
            continue
    if cores:
        out["coreMhz"] = cores
        out["cpuMhzMean"], out["cpuMhzMin"] = round(sum(cores.values()) / len(cores)), min(cores.values())
    if stat:
        out["cpuStat"] = stat
    if pkg:
        out["pkgThrottleCount"] = max(pkg)
    if core:
        out["coreThrottleCount"] = sum(core)
    out["outputMode"] = parse_mode(text)
    return out


def clocks(prev, cur):
    """The busy cores' clock and the busy GPU's clock against their maxima, from two samples: what the verdict reads."""
    out = {}
    stat0, stat1, mhz, top = prev.get("cpuStat", {}), cur.get("cpuStat", {}), cur.get("coreMhz", {}), cur.get("cpuMaxMhz")
    busy = []
    for n, (b1, t1) in stat1.items():
        if n in stat0 and n in mhz and t1 > stat0[n][1] and (b1 - stat0[n][0]) / (t1 - stat0[n][1]) > BUSY:
            busy.append(mhz[n])
    if busy and top:
        out["busyCores"], out["busyCoreClockPct"] = len(busy), round(100 * sum(busy) / len(busy) / top)
    if "gpuRc6Ms" in prev and "gpuRc6Ms" in cur and cur.get("uptimeS", 0) > prev.get("uptimeS", 0):
        # The GPU is busy for the time it was not in RC6, its idle state.
        idle = (cur["gpuRc6Ms"] - prev["gpuRc6Ms"]) / (1000 * (cur["uptimeS"] - prev["uptimeS"]))
        out["gpuBusyPct"] = max(0, round(100 * (1 - idle)))
        # An idle GPU sits at its lowest clock by design: only a busy one's clock says anything.
        if cur.get("gpuMaxMhz") and "gpuMhz" in cur and out["gpuBusyPct"] > 100 * BUSY:
            out["gpuClockPct"] = round(100 * cur["gpuMhz"] / cur["gpuMaxMhz"])
    return out


def limited(cur):
    """Why this sample counts as clock-limited (by power or heat), or None: busy cores or a busy GPU well under their
    maximum clock, or a Pi's flags saying it is under-voltage, capped or throttled now."""
    why = []
    if cur.get("busyCoreClockPct") is not None and cur["busyCoreClockPct"] < 100 * LIMIT:
        why.append(f"{cur['busyCores']} busy cores at {cur['busyCoreClockPct']}% of {cur['cpuMaxMhz']} MHz")
    if cur.get("gpuClockPct") is not None and cur["gpuClockPct"] < 100 * LIMIT:
        why.append(f"GPU {cur['gpuBusyPct']}% busy at {cur['gpuClockPct']}% of {cur['gpuMaxMhz']} MHz")
    flags = cur.get("piThrottled")
    # 0x1 under-voltage, 0x2 ARM frequency capped, 0x4 throttled, 0x8 soft temperature limit, all now (get_throttled).
    if flags and int(flags, 16) & 0xF:
        why.append(f"vcgencmd throttled={flags}")
    return ", ".join(why) or None


def thermal(prev, cur):
    """Intel's thermal throttle counters that rose since the last sample, or None. Power limits do not move them."""
    why = [f"{k} +{cur[k] - prev[k]}" for k in ("pkgThrottleCount", "coreThrottleCount") if k in cur and k in prev and cur[k] > prev[k]]
    return ", ".join(why) or None


def dropped_pct(rows):
    count = sum(r["frames"] for r in rows)
    dropped = sum(r["dropped"] for r in rows)
    return round(100 * dropped / max(1, count + dropped), 2)


def summary(rows):
    """Plain lines: the run, the temperature and clocks, whether and when the clocks were held back, the drops on either
    side, thermal events, and the page's own events (kiosk restarts)."""
    ok = [r for r in rows if r.get("frames") is not None]
    if not ok:
        return ["no samples"]
    t0 = rows[0]["t"]  # the run's start, so an event before the first counted sample is not at a negative time
    mins = lambda r: f"{(r['t'] - t0) / 60:.1f} min"
    lines = [f"{len(ok)} samples over {mins(ok[-1])}; dropped {dropped_pct(ok)}% overall, worst frame {max(r['worstMs'] for r in ok)} ms"]
    # The compositor's mode when it was read; the page's screen only when it never was. Mixing the two would call a
    # sample whose ssh failed a mode change.
    modes = sorted({r["outputMode"] for r in ok if r.get("outputMode")}) or sorted({r["screen"] for r in ok if r.get("screen")})
    lines.append(f"Output mode: {', '.join(modes) or 'unknown'}" + ("  (CHANGED during the run)" if len(modes) > 1 else ""))
    temps = [r["cpuTempC"] for r in ok if "cpuTempC" in r]
    if temps:
        lines.append(f"CPU temperature {min(temps):.1f} to {max(temps):.1f} C (from {ok[0].get('tempSource')})")
    for key, name in (("busyCoreClockPct", "Busy cores' clock, % of max"), ("gpuClockPct", "Busy GPU's clock, % of max"), ("cpuMhzMean", "CPU clock, mean of cores, MHz")):
        v = [r[key] for r in ok if r.get(key) is not None]
        if v:
            q = max(1, len(v) // 10)
            lines.append(f"{name}: first tenth {round(sum(v[:q]) / q)}, last tenth {round(sum(v[-q:]) / q)}, lowest {min(v)}")
    mem = [r["chromiumRssMb"] for r in ok if "chromiumRssMb" in r]
    if mem:
        lines.append(f"Chromium memory {mem[0]} MB at the start, {mem[-1]} MB at the end, {max(mem)} MB at most")
    first = next((r for r in ok if r.get("limited")), None)
    if first:
        n = sum(1 for r in ok if r.get("limited"))
        before = [r for r in ok if r["t"] < first["t"]]
        lines.append(f"Clock-limited (power or heat): yes, first at {mins(first)} ({first['limited']}), in {n} of {len(ok)} samples")
        lines.append(f"Dropped before it {dropped_pct(before) if before else '-'}%, from it on {dropped_pct([r for r in ok if r['t'] >= first['t']])}%")
    elif any(r.get("busyCoreClockPct") is not None or r.get("gpuClockPct") is not None or r.get("piThrottled") for r in ok):
        lines.append(f"Clock-limited (power or heat): no (what was over {round(100 * BUSY)}% busy stayed at {round(100 * LIMIT)}% of its maximum clock or more)")
    elif any(r.get("gpuBusyPct", 0) > 100 * BUSY for r in ok):
        top = max(r.get("gpuBusyPct", 0) for r in ok)
        lines.append(f"Clock-limited (power or heat): not judged, the GPU was up to {top}% busy but its clock or maximum was not read")
    elif any(r.get("cpuMaxMhz") or r.get("gpuMaxMhz") for r in ok):
        lines.append(f"Clock-limited (power or heat): not judged, no core and no GPU was over {round(100 * BUSY)}% busy")
    else:
        lines.append("Clock-limited (power or heat): not judged, no clock or load readings (pass --ssh <device> from a Mac)")
    heat = [r for r in ok if r.get("thermal")]
    lines.append(f"Thermal throttle events: in {len(heat)} samples, first at {mins(heat[0])} ({heat[0]['thermal']})" if heat else "Thermal throttle events: none")
    events = [r for r in rows if r.get("event")]
    if events:
        lines.append("Events: " + "; ".join(f"{mins(r)} {r['event']}" for r in events))
    errors = [r for r in rows if r.get("sensorError")]
    if errors:
        lines.append(f"Sensors unread in {len(errors)} samples (first: {errors[0]['sensorError']})")
    return lines


def load(page, url):
    """Load url, if there is one, and read and zero the counters, so the next sample counts from here: the read."""
    if url:
        page.call("Page.navigate", url=url)
        time.sleep(10)
    return json.loads(page.ev(PLAYER))


def read_page(p, up, url, connect, first):
    """One sample of the page: (the page, its uptime, the row's fields). `p` is None after a lost page, and `connect`
    makes a new one; `up` is the uptime the last read saw, so a page whose uptime fell is a new page."""
    row = {}
    try:
        if p is None:
            # A new connection: its counters ran from before this run, or the page is new, so this sample reads
            # none and the next reads the interval from here.
            p = connect()
            row["event"] = "connected" if first else "page back"
            up = load(p, url)["up"]
            if url:
                row["event"] += f", loaded {url}"
            return p, up, row
        s = json.loads(p.ev(PLAYER))
        if up is not None and s["up"] < up:
            # A new page in the same tab: the kiosk restarted (its supervisor, a crash) and plays its own URL.
            row["event"] = f"kiosk restarted, page up {s['up']} s"
            if url:
                # The counters now run from the load: this sample counts none, and the load's uptime is the baseline,
                # so a restart right after it is caught too.
                up = load(p, url)["up"]
                row["event"] += f", loaded {url}"
                return p, up, row
        up = s["up"]
        f = s["frames"]
        row.update(spot=s["spot"], played=s["played"], skipped=s["skipped"], frames=f["count"], dropped=f["dropped"],
                   droppedPct=round(100 * f["dropped"] / max(1, f["count"] + f["dropped"]), 2), worstMs=f["maxMs"],
                   stalls=s["stalls"], heapMb=s["heap"], lastError=s["err"], screen=s["screen"],
                   byPhase={k: round(100 * v["dropped"] / max(1, v["count"] + v["dropped"]), 2) for k, v in s["byPhase"].items()})
    except RuntimeError as e:
        # The page is there but the player is not up yet (__sf undefined while it loads): try again next sample.
        row["event"] = f"player not ready: {e}"
    except (ConnectionError, OSError, StopIteration, ValueError) as e:
        # The page went away (a kiosk restart) or is not there yet: an event, then connect again next sample.
        row["event"] = f"page lost: {e}"
        p, up = None, None
    return p, up, row


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--hours", type=float, default=2)
    a.add_argument("--every", type=float, default=5)
    a.add_argument("--url")
    a.add_argument("--ssh")
    a.add_argument("--out", default="soak.jsonl")
    args = a.parse_args()
    running = spoilers_running(args.ssh)
    if running:
        sys.exit(f"soak.py: {', '.join(running)} running; hold them off for the run as root: {HOLD_OFF}")

    p, rows, prev, up = None, [], {}, None
    stop = []
    signal.signal(signal.SIGINT, lambda *_: stop.append(1))
    end = time.time() + args.hours * 3600
    while time.time() < end and not stop:
        row = {"t": round(time.time(), 1), "time": time.strftime("%Y-%m-%dT%H:%M:%S")}
        p, up, fields = read_page(p, up, args.url, lambda: Page(":8090/"), not rows)
        row.update(fields)
        out, err = run_sh(SENSORS, args.ssh)
        if err:
            row["sensorError"] = err
        row.update(parse_sensors(out))
        row.update(clocks(prev, row))
        row["limited"], row["thermal"] = limited(row), thermal(prev, row)
        prev = row if not err else prev
        rows.append(row)
        with open(args.out, "a") as fh:
            fh.write(json.dumps({k: v for k, v in row.items() if k not in ("cpuStat",)}) + "\n")
        print(f"{row['time']}  {row.get('spot', '?'):18s} drop {row.get('droppedPct', '-'):>6}%  worst {row.get('worstMs', '-'):>4} ms"
              f"  {row.get('cpuTempC', '-')} C  busy cores {row.get('busyCoreClockPct', '-')}%  gpu {row.get('gpuMhz', '-')} MHz"
              f"  {row.get('outputMode') or row.get('screen', '')}  chromium {row.get('chromiumRssMb', '-')} MB"
              f"{'  LIMITED ' + row['limited'] if row['limited'] else ''}{'  THERMAL ' + row['thermal'] if row['thermal'] else ''}"
              f"{'  ' + row['event'] if row.get('event') else ''}{'  ' + row['sensorError'] if row.get('sensorError') else ''}", flush=True)
        if not stop:
            time.sleep(args.every)
    print("\n".join(["", "SUMMARY"] + summary(rows)))


if __name__ == "__main__":
    main()

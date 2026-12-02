#!/usr/bin/env python3
"""Play the torture playlist for hours and log whether the box throttles, and whether drops follow.

  soak.py [--hours 2] [--every 5] [--url PLAYER_URL] [--ssh root@device] [--out soak.jsonl]

Every `every` seconds it reads and zeroes the player's frame counters (__sf, as device/pi/soak.py does), and reads the
device's sensors: CPU package temperature, the cores' frequencies and Intel's throttle counters, the i915 GPU frequency,
or on a Pi vcgencmd's temperature, ARM and V3D clocks and throttle flags; and Chromium's memory. One JSON line a sample.
At the end, or on Ctrl-C, it prints a summary: did it throttle, from when, and the dropped frames before and after.

--url loads the player there first (for example http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./content/stress-v2);
without it the kiosk's page plays what it plays. --ssh reads the sensors on that host, for a run from a Mac through
`ssh -L 9222:127.0.0.1:9222 <device>` (SF_CDP sets the DevTools address); without it they are read on this machine.
"""
import argparse, json, signal, subprocess, sys, time
from cdp import Page

# One shell round trip per sample, the same on every box; a source the box lacks prints nothing.
SENSORS = r"""
for z in /sys/class/thermal/thermal_zone*; do [ -r $z/temp ] && echo "zone $(cat $z/type) $(cat $z/temp)"; done
for f in /sys/devices/system/cpu/cpu[0-9]*/cpufreq/scaling_cur_freq; do [ -r $f ] && echo "cpufreq $(cat $f)"; done
f=/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq; [ -r $f ] && echo "cpumax $(cat $f)"
for f in /sys/devices/system/cpu/cpu[0-9]*/thermal_throttle/package_throttle_count; do [ -r $f ] && echo "pkgthrottle $(cat $f)"; done
for f in /sys/devices/system/cpu/cpu[0-9]*/thermal_throttle/core_throttle_count; do [ -r $f ] && echo "corethrottle $(cat $f)"; done
for f in /sys/class/drm/card*/gt_cur_freq_mhz; do [ -r $f ] && echo "gpufreq $(cat $f)" && break; done
for f in /sys/class/drm/card*/gt_max_freq_mhz; do [ -r $f ] && echo "gpumax $(cat $f)" && break; done
if command -v vcgencmd >/dev/null; then
  echo "pi $(vcgencmd measure_temp) $(vcgencmd measure_clock arm) $(vcgencmd measure_clock v3d) $(vcgencmd get_throttled)"
fi
ps -eo rss=,comm= | awk 'tolower($2) ~ /chrom/ {s += $1; n++} END {if (n) print "chromium", s, n}'
awk '/MemAvailable/ {print "memavail", $2}' /proc/meminfo 2>/dev/null
"""

PLAYER = ("(() => { const s = {spot: __sf.spot, played: __sf.played, skipped: __sf.skipped, frames: __sf.frames,"
          " byPhase: __sf.byPhase, stalls: __sf.stalls.length, heap: __sf.heapMb, err: __sf.lastError};"
          " __sf.frames = {count: 0, dropped: 0, maxMs: 0}; __sf.byPhase = {}; __sf.stalls.length = 0; return JSON.stringify(s); })()")


def parse_sensors(text):
    """The sensor script's output as one flat record; a reading the box does not have is left out."""
    out, freqs, pkg, core = {}, [], [], []
    for line in text.splitlines():
        f = line.split()
        if not f:
            continue
        if f[0] == "zone" and len(f) == 3:
            c = int(f[2]) / 1000
            # Intel's package sensor when there is one, else the hottest zone (the Pi's cpu-thermal, an x86 acpitz).
            if f[1] == "x86_pkg_temp":
                out["cpuTempC"], out["tempSource"] = c, "x86_pkg_temp"
            elif out.get("tempSource") != "x86_pkg_temp" and c > out.get("cpuTempC", -1):
                out["cpuTempC"], out["tempSource"] = c, f[1]
        elif f[0] == "cpufreq":
            freqs.append(int(f[1]) // 1000)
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
        elif f[0] == "pi":
            kv = dict(x.split("=", 1) for x in f[1:] if "=" in x)
            out["cpuTempC"], out["tempSource"] = float(kv["temp"].rstrip("'C")), "vcgencmd"
            clocks = [int(x.split("=")[1]) // 1_000_000 for x in f[1:] if x.startswith("frequency(")]
            if len(clocks) == 2:
                freqs, out["gpuMhz"] = [clocks[0]], clocks[1]
            out["piThrottled"] = kv.get("throttled")
        elif f[0] == "chromium":
            out["chromiumRssMb"], out["chromiumProcs"] = round(int(f[1]) / 1024), int(f[2])
        elif f[0] == "memavail":
            out["memAvailableMb"] = round(int(f[1]) / 1024)
    if freqs:
        out["cpuMhzMean"], out["cpuMhzMin"] = round(sum(freqs) / len(freqs)), min(freqs)
    if pkg:
        out["pkgThrottleCount"] = max(pkg)
    if core:
        out["coreThrottleCount"] = sum(core)
    return out


def throttled(prev, cur):
    """Why this sample counts as throttled, or None. Throttle counters that rose, or a Pi's flags saying it is now."""
    why = []
    for k in ("pkgThrottleCount", "coreThrottleCount"):
        if k in cur and k in prev and cur[k] > prev[k]:
            why.append(f"{k} +{cur[k] - prev[k]}")
    flags = cur.get("piThrottled")
    if flags:
        bits = int(flags, 16)
        # 0x2 ARM frequency capped, 0x4 throttled now, 0x8 soft temperature limit now (vcgencmd get_throttled).
        if bits & 0xE:
            why.append(f"vcgencmd throttled={flags}")
    return ", ".join(why) or None


def dropped_pct(rows):
    count = sum(r["frames"] for r in rows)
    dropped = sum(r["dropped"] for r in rows)
    return round(100 * dropped / max(1, count + dropped), 2)


def summary(rows):
    """Plain lines: the temperature and clocks over the run, whether and when it throttled, and the drops around it."""
    ok = [r for r in rows if r.get("frames") is not None]
    if not ok:
        return ["no samples"]
    t0 = ok[0]["t"]
    mins = lambda r: f"{(r['t'] - t0) / 60:.1f} min"
    temps = [r["cpuTempC"] for r in ok if "cpuTempC" in r]
    lines = [f"{len(ok)} samples over {mins(ok[-1])}; dropped {dropped_pct(ok)}% overall, worst frame {max(r['worstMs'] for r in ok)} ms"]
    if temps:
        lines.append(f"CPU temperature {min(temps):.1f} to {max(temps):.1f} C (from {ok[0].get('tempSource')})")
    for key, name in (("cpuMhzMean", "CPU clock, mean of cores"), ("gpuMhz", "GPU clock")):
        v = [r[key] for r in ok if key in r]
        if v:
            q = max(1, len(v) // 10)
            lines.append(f"{name}: first tenth {round(sum(v[:q]) / q)} MHz, last tenth {round(sum(v[-q:]) / q)} MHz, lowest {min(v)} MHz")
    mem = [r["chromiumRssMb"] for r in ok if "chromiumRssMb" in r]
    if mem:
        lines.append(f"Chromium memory {mem[0]} MB at the start, {mem[-1]} MB at the end, {max(mem)} MB at most")
    first = next((r for r in ok if r.get("throttled")), None)
    if not first:
        lines.append("Throttled: no (no throttle counter rose; on a Pi, no throttle flag was set)")
        return lines
    n = sum(1 for r in ok if r.get("throttled"))
    before = [r for r in ok if r["t"] < first["t"]]
    after = [r for r in ok if r["t"] >= first["t"]]
    lines.append(f"Throttled: yes, first at {mins(first)} ({first['throttled']}), in {n} of {len(ok)} samples")
    lines.append(f"Dropped before it {dropped_pct(before) if before else '-'}%, from it on {dropped_pct(after)}%")
    return lines


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--hours", type=float, default=2)
    a.add_argument("--every", type=float, default=5)
    a.add_argument("--url")
    a.add_argument("--ssh")
    a.add_argument("--out", default="soak.jsonl")
    args = a.parse_args()
    read = (["ssh", "-o", "BatchMode=yes", args.ssh, "sh", "-s"] if args.ssh else ["sh", "-s"])

    p = Page(":8090/")
    if args.url:
        p.call("Page.navigate", url=args.url)
        time.sleep(10)
    p.ev(PLAYER)
    rows, prev = [], {}
    stop = []
    signal.signal(signal.SIGINT, lambda *_: stop.append(1))
    end = time.time() + args.hours * 3600
    while time.time() < end and not stop:
        time.sleep(args.every)
        row = {"t": round(time.time(), 1), "time": time.strftime("%Y-%m-%dT%H:%M:%S")}
        try:
            s = json.loads(p.ev(PLAYER))
            f = s["frames"]
            row.update(spot=s["spot"], played=s["played"], skipped=s["skipped"], frames=f["count"], dropped=f["dropped"],
                       droppedPct=round(100 * f["dropped"] / max(1, f["count"] + f["dropped"]), 2), worstMs=f["maxMs"],
                       stalls=s["stalls"], heapMb=s["heap"], lastError=s["err"],
                       byPhase={k: round(100 * v["dropped"] / max(1, v["count"] + v["dropped"]), 2) for k, v in s["byPhase"].items()})
        except Exception as e:
            row["error"] = f"player: {e}"
        r = subprocess.run(read, input=SENSORS, capture_output=True, text=True, timeout=30)
        row.update(parse_sensors(r.stdout))
        row["throttled"] = throttled(prev, row)
        prev = row
        rows.append(row)
        with open(args.out, "a") as fh:
            fh.write(json.dumps(row) + "\n")
        print(f"{row['time']}  {row.get('spot', '?'):18s} drop {row.get('droppedPct', '-'):>6}%  worst {row.get('worstMs', '-'):>4} ms"
              f"  {row.get('cpuTempC', '-')} C  cpu {row.get('cpuMhzMean', '-')} MHz  gpu {row.get('gpuMhz', '-')} MHz"
              f"  chromium {row.get('chromiumRssMb', '-')} MB{'  THROTTLED ' + row['throttled'] if row['throttled'] else ''}", flush=True)
    print("\n".join(["", "SUMMARY"] + summary(rows)))


if __name__ == "__main__":
    main()

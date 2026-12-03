"""soak.py's reading of the sensors and its verdicts, on outputs as an x86 box and a Pi print them.

  python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'
"""
import json, unittest
from unittest import mock
from soak import clocks, limited, parse_sensors, read_page, summary, thermal


def x86(uptime, freqs, stat, rc6, gpu=750, pkg=12):
    """An N100-like box: 4 cores at 3400 MHz max, an i915 GPU at 750 MHz max."""
    lines = [f"uptime {uptime}", "zone acpitz 27800", "zone x86_pkg_temp 71000"]
    lines += [f"cpufreq {i} {f * 1000}" for i, f in enumerate(freqs)]
    # stat cpuN user nice system idle iowait irq softirq steal
    lines += [f"stat cpu{i} {busy} 0 0 {idle} 0 0 0 0" for i, (busy, idle) in enumerate(stat)]
    lines += ["cpumax 3400000", f"pkgthrottle {pkg}", "corethrottle 3", f"gpufreq {gpu}", "gpumax 750", f"gpurc6 {rc6}",
              "chromium 1048576 9", "memavail 2048000", "mode 3840x2160@60.000000"]
    return parse_sensors("\n".join(lines))


PI = """uptime 100.0
zone cpu-thermal 61300
cpufreq 0 1800000
pi temp=61.3'C frequency(48)=1800404352 frequency(46)=500000000 throttled=0x50001
chromium 524288 7
"""


class Sensors(unittest.TestCase):
    def test_x86_reads_the_package_sensor_clocks_and_mode(self):
        s = x86(10.0, [3400, 2600, 800, 3400], [(100, 900)] * 4, 1000)
        self.assertEqual((s["cpuTempC"], s["tempSource"]), (71.0, "x86_pkg_temp"))
        self.assertEqual((s["cpuMhzMean"], s["cpuMhzMin"], s["cpuMaxMhz"], s["gpuMaxMhz"]), (2550, 800, 3400, 750))
        self.assertEqual((s["pkgThrottleCount"], s["chromiumRssMb"], s["outputMode"]), (12, 1024, "3840x2160@60.000000"))

    def test_a_box_with_no_sensors_reads_nothing(self):
        self.assertEqual(parse_sensors(""), {"outputMode": None})

    def test_a_half_answered_sensor_is_left_out_not_fatal(self):
        # vcgencmd without /dev/vchiq prints nothing after "pi"; a GPU with no maximum file prints a bare "gpumax".
        s = parse_sensors("pi \ngpumax\ngpufreq 300\nzone cpu-thermal 50000\n")
        self.assertEqual((s["cpuTempC"], s["gpuMhz"]), (50.0, 300))
        self.assertNotIn("gpuMaxMhz", s)


class Verdict(unittest.TestCase):
    def test_power_limit_counts_though_no_thermal_counter_moves(self):
        # Two cores busy at 1900 MHz of 3400 (PL1 holding them back), two idle; the throttle counters do not move.
        a = x86(10.0, [800] * 4, [(0, 0)] * 4, 0)
        b = x86(15.0, [1900, 1900, 800, 800], [(450, 50), (450, 50), (10, 490), (10, 490)], 0)
        b.update(clocks(a, b))
        self.assertEqual(limited(b), "2 busy cores at 56% of 3400 MHz")
        self.assertIsNone(thermal(a, b))

    def test_busy_cores_near_their_maximum_are_not_limited(self):
        a = x86(10.0, [800] * 4, [(0, 0)] * 4, 0)
        b = x86(15.0, [2900, 2900, 800, 800], [(450, 50), (450, 50), (10, 490), (10, 490)], 0)
        b.update(clocks(a, b))
        self.assertIsNone(limited(b))

    def test_a_busy_gpu_held_low_is_limited_an_idle_one_is_not(self):
        a = x86(10.0, [800] * 4, [(0, 0)] * 4, 0)
        busy = x86(15.0, [800] * 4, [(0, 500)] * 4, 1000, gpu=400)  # 1 s of RC6 in 5 s: 80% busy
        busy.update(clocks(a, busy))
        self.assertEqual(limited(busy), "GPU 80% busy at 53% of 750 MHz")
        idle = x86(15.0, [800] * 4, [(0, 500)] * 4, 4900, gpu=300)
        idle.update(clocks(a, idle))
        self.assertIsNone(limited(idle))
        self.assertNotIn("gpuClockPct", idle)  # an idle GPU's low clock is not a reading of its limit

    def test_a_busy_gpu_whose_clock_was_not_read_is_not_fatal(self):
        # i915 answered a bare "gpufreq" mid-update: the sample has a maximum and a busy RC6 reading but no clock.
        a = parse_sensors("uptime 10.0\ngpufreq 300\ngpumax 750\ngpurc6 0\n")
        b = parse_sensors("uptime 15.0\ngpufreq\ngpumax 750\ngpurc6 0\n")
        b.update(clocks(a, b))
        self.assertEqual(b["gpuBusyPct"], 100)
        self.assertNotIn("gpuClockPct", b)
        self.assertIsNone(limited(b))

    def test_thermal_events_apart(self):
        a = x86(10.0, [800] * 4, [(0, 0)] * 4, 0, pkg=12)
        b = x86(15.0, [800] * 4, [(0, 0)] * 4, 0, pkg=15)
        self.assertEqual(thermal(a, b), "pkgThrottleCount +3")

    def test_a_pi_under_voltage_now_is_limited(self):
        s = parse_sensors(PI)
        self.assertEqual((s["cpuTempC"], s["armMhz"], s["gpuMhz"]), (61.3, 1800, 500))
        self.assertEqual(limited(s), "vcgencmd throttled=0x50001")
        self.assertIsNone(limited(parse_sensors(PI.replace("0x50001", "0x50000"))))  # only past events


class Summary(unittest.TestCase):
    def row(self, t, dropped, why=None, **kw):
        return {"t": t, "frames": 300, "dropped": dropped, "worstMs": 20, "cpuTempC": 60 + t / 60, "tempSource": "x86_pkg_temp",
                "busyCoreClockPct": 90, "limited": why, "outputMode": "1920x1080@60.000000", **kw}

    def test_says_when_the_clocks_were_held_back_and_the_drops_either_side(self):
        rows = [self.row(0, 0), self.row(300, 0), self.row(600, 30, "2 busy cores at 56% of 3400 MHz"), self.row(900, 30)]
        lines = summary(rows)
        self.assertIn("Clock-limited (power or heat): yes, first at 10.0 min (2 busy cores at 56% of 3400 MHz), in 1 of 4 samples", lines)
        self.assertIn("Dropped before it 0.0%, from it on 9.09%", lines)
        self.assertIn("Thermal throttle events: none", lines)

    def test_no_clock_readings_is_not_judged_rather_than_no(self):
        rows = [{"t": 0, "frames": 300, "dropped": 0, "worstMs": 10}]
        self.assertIn("Clock-limited (power or heat): not judged, no clock or load readings (pass --ssh <device> from a Mac)", summary(rows))

    def test_a_sample_whose_mode_was_not_read_is_no_mode_change(self):
        rows = [self.row(0, 0), self.row(60, 0, outputMode=None, screen="1920x1080@1", sensorError="ssh timed out"), self.row(120, 0)]
        self.assertIn("Output mode: 1920x1080@60.000000", summary(rows))

    def test_sensors_that_never_saw_load_are_not_judged(self):
        rows = [{"t": 0, "frames": 300, "dropped": 0, "worstMs": 10, "cpuMaxMhz": 3400, "gpuMaxMhz": 750}]
        self.assertIn("Clock-limited (power or heat): not judged, no core and no GPU was over 50% busy", summary(rows))

    def test_a_busy_gpu_with_no_clock_percentage_is_not_called_idle(self):
        rows = [{"t": 0, "frames": 300, "dropped": 0, "worstMs": 10, "cpuMaxMhz": 3400, "gpuBusyPct": 100}]
        lines = summary(rows)
        self.assertIn("Clock-limited (power or heat): not judged, the GPU was up to 100% busy but its clock or maximum was not read", lines)

    def test_a_mode_change_and_a_kiosk_restart_are_said(self):
        rows = [self.row(0, 0), self.row(60, 0, outputMode="3840x2160@60.000000", event="kiosk restarted, page up 3 s")]
        lines = summary(rows)
        self.assertIn("Output mode: 1920x1080@60.000000, 3840x2160@60.000000  (CHANGED during the run)", lines)
        self.assertIn("Events: 1.0 min kiosk restarted, page up 3 s", lines)

    def test_events_are_timed_from_the_start_of_the_run(self):
        rows = [{"t": 0, "event": "connected"}, self.row(12, 0), self.row(72, 0)]
        self.assertIn("Events: 0.0 min connected", summary(rows))



class Page:
    """A DevTools page whose player answers these uptimes in turn, as soak.PLAYER reads them; it records navigations."""

    def __init__(self, *ups):
        self.ups, self.navigated = list(ups), []

    def call(self, method, **params):
        self.navigated.append(params["url"])

    def ev(self, expression):
        return json.dumps({"spot": "a", "played": 1, "skipped": 0, "frames": {"count": 300, "dropped": 0, "maxMs": 17},
                           "byPhase": {}, "stalls": 0, "heap": 50, "err": None, "up": self.ups.pop(0), "screen": "1920x1080@1"})


@mock.patch("soak.time.sleep")
class Reconnect(unittest.TestCase):
    URL = "http://127.0.0.1:8090/index.html?content=./content/stress-v2"

    def test_a_restart_right_after_a_reload_is_caught_and_reloads_again(self, _sleep):
        # The kiosk restarts, the soak reloads --url (the player is up 10 s by the read that zeroes it), then the kiosk
        # restarts again and its page is up 2 s: the soak must see that and load --url again.
        page = Page(3, 10, 2, 12)
        p, up, row = read_page(page, 595, self.URL, None, False)
        self.assertEqual((up, row["event"]), (10, f"kiosk restarted, page up 3 s, loaded {self.URL}"))
        p, up, row = read_page(p, up, self.URL, None, False)
        self.assertEqual((up, row["event"]), (12, f"kiosk restarted, page up 2 s, loaded {self.URL}"))
        self.assertEqual(page.navigated, [self.URL, self.URL])

    def test_a_reconnect_starts_counting_from_the_load_and_logs_no_frames(self, _sleep):
        page = Page(10, 4, 11)
        p, up, row = read_page(None, None, self.URL, lambda: page, True)
        self.assertEqual((up, row), (10, {"event": f"connected, loaded {self.URL}"}))
        p, up, row = read_page(p, up, self.URL, None, False)
        self.assertEqual(row["event"], f"kiosk restarted, page up 4 s, loaded {self.URL}")


if __name__ == "__main__":
    unittest.main()

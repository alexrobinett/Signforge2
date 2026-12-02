"""soak.py's reading of the sensors and its summary, on outputs as an x86 box and a Pi print them.

  python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'
"""
import unittest
from soak import parse_sensors, summary, throttled

X86 = """zone acpitz 27800
zone x86_pkg_temp 71000
zone INT3400 Thermal 20000
cpufreq 2700000
cpufreq 2600000
cpufreq 800000
cpufreq 2700000
cpumax 3400000
pkgthrottle 12
pkgthrottle 12
corethrottle 3
corethrottle 1
gpufreq 750
gpumax 750
chromium 1048576 9
memavail 2048000
"""
PI = """zone cpu-thermal 61300
cpufreq 1800000
pi temp=61.3'C frequency(48)=1800404352 frequency(46)=500000000 throttled=0x80008
chromium 524288 7
memavail 1024000
"""


class Sensors(unittest.TestCase):
    def test_x86_reads_the_package_sensor_and_the_counters(self):
        s = parse_sensors(X86)
        self.assertEqual((s["cpuTempC"], s["tempSource"]), (71.0, "x86_pkg_temp"))
        self.assertEqual((s["cpuMhzMean"], s["cpuMhzMin"], s["cpuMaxMhz"]), (2200, 800, 3400))
        self.assertEqual((s["pkgThrottleCount"], s["coreThrottleCount"]), (12, 4))
        self.assertEqual((s["gpuMhz"], s["chromiumRssMb"], s["chromiumProcs"], s["memAvailableMb"]), (750, 1024, 9, 2000))

    def test_a_pi_reads_vcgencmd(self):
        s = parse_sensors(PI)
        self.assertEqual((s["cpuTempC"], s["tempSource"], s["cpuMhzMean"], s["gpuMhz"]), (61.3, "vcgencmd", 1800, 500))
        self.assertEqual(throttled({}, s), "vcgencmd throttled=0x80008")

    def test_a_box_with_no_sensors_reads_nothing(self):
        self.assertEqual(parse_sensors(""), {})

    def test_throttled_when_a_counter_rises_and_not_otherwise(self):
        self.assertIsNone(throttled({"pkgThrottleCount": 12}, {"pkgThrottleCount": 12}))
        self.assertEqual(throttled({"pkgThrottleCount": 12}, {"pkgThrottleCount": 15}), "pkgThrottleCount +3")
        self.assertIsNone(throttled({}, {"piThrottled": "0x50000"}))  # only past events: not throttled now


class Summary(unittest.TestCase):
    def row(self, t, dropped, why=None):
        return {"t": t, "frames": 300, "dropped": dropped, "worstMs": 20, "cpuTempC": 60 + t / 60, "tempSource": "x86_pkg_temp",
                "cpuMhzMean": 2600, "throttled": why}

    def test_says_when_it_throttled_and_the_drops_either_side(self):
        rows = [self.row(0, 0), self.row(300, 0), self.row(600, 30, "pkgThrottleCount +4"), self.row(900, 30)]
        lines = summary(rows)
        self.assertIn("Throttled: yes, first at 10.0 min (pkgThrottleCount +4), in 1 of 4 samples", lines)
        self.assertIn("Dropped before it 0.0%, from it on 9.09%", lines)

    def test_says_no_when_nothing_rose(self):
        self.assertIn("Throttled: no (no throttle counter rose; on a Pi, no throttle flag was set)", summary([self.row(0, 0), self.row(5, 1)]))


if __name__ == "__main__":
    unittest.main()

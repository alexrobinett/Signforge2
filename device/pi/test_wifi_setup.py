"""wifi_setup.py's parsing and its handling of what a phone sends. Run: python3 -m unittest discover -s device/pi"""
import http.client
import threading
import unittest
from unittest import mock

import wifi_setup as w


class Fields(unittest.TestCase):
    def test_splits_at_colons_and_unescapes(self):
        self.assertEqual(w.fields(r"Shop\: Floor:72:WPA2"), ["Shop: Floor", "72", "WPA2"])
        self.assertEqual(w.fields(r"back\\slash:10:WPA2"), ["back\\slash", "10", "WPA2"])
        self.assertEqual(w.fields("::"), ["", "", ""])


class Scan(unittest.TestCase):
    def test_keeps_named_passphrase_networks_strongest_first_once_each(self):
        out = "Cafe:40:WPA2\nShop:80:WPA2 WPA3\nCafe:65:WPA2\n:90:WPA2\nOpen:99:\nCorp:95:WPA2 802.1X\n"
        self.assertEqual(
            w.parse_scan(out),
            [{"ssid": "Shop", "signal": 80, "key_mgmt": "wpa-psk"}, {"ssid": "Cafe", "signal": 65, "key_mgmt": "wpa-psk"}],
        )

    def test_a_wpa3_only_network_is_joined_with_sae(self):
        self.assertEqual(w.parse_scan("Modern:85:WPA3\n"), [{"ssid": "Modern", "signal": 85, "key_mgmt": "sae"}])
        self.assertIn("key-mgmt=sae\n", w.keyfile("Modern", "password1", "sae"))

    def test_caps_the_list(self):
        out = "".join(f"net{i}:{i % 100}:WPA2\n" for i in range(80))
        self.assertEqual(len(w.parse_scan(out)), w.MAX_NETWORKS)


class Keyfile(unittest.TestCase):
    def test_passphrase_bounds(self):
        self.assertTrue(w.valid_psk("12345678"))
        self.assertTrue(w.valid_psk("x" * 63))
        self.assertFalse(w.valid_psk("1234567"))
        self.assertFalse(w.valid_psk("x" * 64))
        self.assertFalse(w.valid_psk("pass\nword"))
        self.assertFalse(w.valid_psk("pässwörd"))

    def test_a_name_cannot_add_a_line_or_a_section(self):
        text = w.keyfile("x\n[connection]\nid=evil", "password1")
        self.assertEqual(text.count("\n[connection]"), 0)
        self.assertEqual(text.count("\nid="), 1)
        self.assertIn("ssid=120;10;91;", text)

    def test_setups_profile_is_not_the_installers(self):
        self.assertIn("\nid=signforge-wifi-chosen\n", w.keyfile("n", "password1"))
        self.assertIn("\nid=signforge-wifi\n", w.keyfile("n", "password1", profile="signforge-wifi"))

    def test_passphrase_escapes(self):
        self.assertIn("psk=a\\\\b12345\n", w.keyfile("n", "a\\b12345"))
        self.assertIn("psk=\\s leading\n", w.keyfile("n", "  leading"))


class Choice(unittest.TestCase):
    networks = [{"ssid": "Shop Floor", "signal": 80, "key_mgmt": "wpa-psk"}]

    def test_a_listed_network_and_a_passphrase(self):
        picked = ("Shop Floor", "correct horse", "wpa-psk")
        self.assertEqual(w.choice("token=T0K&ssid=Shop+Floor&psk=correct+horse", self.networks, "T0K"), (picked, ""))

    def test_a_network_that_was_not_scanned_is_refused(self):
        picked, error = w.choice("token=T0K&ssid=Elsewhere&psk=correct+horse", self.networks, "T0K")
        self.assertIsNone(picked)
        self.assertTrue(error)

    def test_a_form_with_too_many_fields_is_refused(self):
        picked, error = w.choice("a=1&b=2&c=3&d=4&e=5", self.networks, "T0K")
        self.assertIsNone(picked)
        self.assertTrue(error)

    def test_a_form_without_this_rounds_token_is_refused(self):
        for body in ("ssid=Shop+Floor&psk=correct+horse", "token=other&ssid=Shop+Floor&psk=correct+horse"):
            picked, error = w.choice(body, self.networks, "T0K")
            self.assertIsNone(picked)
            self.assertTrue(error)
        self.assertIsNone(w.choice("token=&ssid=Shop+Floor&psk=correct+horse", self.networks, "")[0])

    def test_a_bad_passphrase_is_refused(self):
        picked, error = w.choice("token=T0K&ssid=Shop+Floor&psk=short", self.networks, "T0K")
        self.assertIsNone(picked)
        self.assertTrue(error)


class Pages(unittest.TestCase):
    def test_a_network_name_is_escaped_in_the_form(self):
        page = w.portal_form([{"ssid": '<script>"x"</script>', "signal": 50, "key_mgmt": "wpa-psk"}], "T0K")
        self.assertNotIn("<script>", page)

    def test_a_network_name_cannot_close_the_panel_pages_script(self):
        s = dict(w.state, phase="joining", joining="</script><script>alert(1)</script>")
        self.assertNotIn("<script>alert", w.screen_page(s))

    def test_the_panel_shows_no_code_before_the_hotspot_is_up(self):
        self.assertNotIn("<svg", w.screen_page(dict(w.state, phase="starting")))

    def test_the_qr_text(self):
        self.assertEqual(w.wifi_qr("SignForge-AB2C", "ABCD2345"), "WIFI:T:WPA;S:SignForge-AB2C;P:ABCD2345;;")


class PortalRequests(unittest.TestCase):
    """The portal over a real socket on loopback; the Host header is what a phone on the hotspot would send."""

    def setUp(self):
        w.set_state(phase="hotspot", networks=[{"ssid": "Shop Floor", "signal": 80, "key_mgmt": "wpa-psk"}], pending=None, token="T0K", open=True)
        # Not w.serve: its serve_forever polls every half second, which shutdown() waits out.
        self.server = w.ThreadingHTTPServer(("127.0.0.1", 0), w.Portal)
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, host, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(conn.close)
        headers = {"Host": host}
        if body is not None:
            headers["content-type"] = "application/x-www-form-urlencoded"
        conn.request(method, path, body=body, headers=headers)
        return conn.getresponse()

    def test_another_host_is_sent_to_the_page(self):
        res = self.request("GET", "/hotspot-detect.html", "captive.apple.com")
        self.assertEqual((res.status, res.getheader("location")), (302, f"http://{w.AP_ADDR}/"))

    def test_the_page_lists_the_networks(self):
        res = self.request("GET", "/", w.AP_ADDR)
        self.assertEqual(res.status, 200)
        self.assertIn("Shop Floor", res.read().decode())

    def test_the_first_choice_is_kept(self):
        self.assertEqual(self.request("POST", "/join", w.AP_ADDR, "token=T0K&ssid=Shop+Floor&psk=correct+horse").status, 200)
        self.request("POST", "/join", w.AP_ADDR, "token=T0K&ssid=Shop+Floor&psk=another+password").read()
        self.assertEqual(w.state["pending"], ("Shop Floor", "correct horse", "wpa-psk"))

    def test_only_the_page_counts_as_someone_using_the_hotspot(self):
        w.set_state(seen=0.0)
        self.request("GET", "/generate_204", "connectivitycheck.gstatic.com").read()
        self.assertEqual(w.state["seen"], 0.0)
        self.request("POST", "/join", "evil.example", "token=T0K&ssid=Shop+Floor&psk=correct+horse").read()
        self.assertEqual(w.state["seen"], 0.0)
        self.request("GET", "/", w.AP_ADDR).read()
        self.assertGreater(w.state["seen"], 0.0)

    def test_a_post_for_another_host_is_refused(self):
        self.assertEqual(self.request("POST", "/join", "evil.example", "token=T0K&ssid=Shop+Floor&psk=correct+horse").status, 400)
        self.assertIsNone(w.state["pending"])

    def test_the_page_carries_the_token(self):
        self.assertIn('name="token" value="T0K"', self.request("GET", "/", w.AP_ADDR).read().decode())

    def test_a_choice_is_refused_once_the_round_is_closed(self):
        w.set_state(open=False)
        self.assertEqual(self.request("POST", "/join", w.AP_ADDR, "token=T0K&ssid=Shop+Floor&psk=correct+horse").status, 400)
        self.assertIsNone(w.state["pending"])

    def test_a_refused_choice_is_not_kept(self):
        self.assertEqual(self.request("POST", "/join", w.AP_ADDR, "token=T0K&ssid=Elsewhere&psk=correct+horse").status, 400)
        self.assertIsNone(w.state["pending"])


class FakeTime:
    """wifi_setup's clock: sleep() moves it, and nothing waits."""

    def __init__(self):
        self.now = 1000.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class Round(unittest.TestCase):
    """setup_round with NetworkManager, the portal and the clock faked."""

    def setUp(self):
        self.time = FakeTime()
        self.calls = []
        w.set_state(phase="starting", pending=None, error="", seen=0.0, open=False)
        for name, fake in (
            ("time", self.time),
            ("scan", lambda dev: [{"ssid": "Shop Floor", "signal": 80, "key_mgmt": "wpa-psk"}]),
            ("hotspot_up", lambda *a: True),
            ("portal_up", lambda: mock.Mock()),
            ("nm", lambda *a, **k: (0, "")),
            ("online", lambda: False),
            ("join", lambda *a: self.calls.append(a) or True),
        ):
            patcher = mock.patch.object(w, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_an_unused_hotspot_goes_down_after_the_round(self):
        start = self.time.now
        self.assertFalse(w.setup_round("wlan0", "SignForge-TEST", "ABCDEFGH2345"))
        self.assertGreater(self.time.now - start, w.ROUND_S)
        self.assertLess(self.time.now - start, w.ROUND_S + w.RETRY_WAIT_S + 60)
        self.assertEqual(self.calls, [])
        self.assertFalse(w.state["open"])

    def test_a_phone_on_the_page_keeps_the_hotspot_up(self):
        start = self.time.now
        sleep = self.time.sleep

        def sleep_with_a_phone(seconds):
            sleep(seconds)
            if self.time.now - start < w.ROUND_S + 300:
                w.set_state(seen=self.time.now)

        self.time.sleep = sleep_with_a_phone
        w.setup_round("wlan0", "SignForge-TEST", "ABCDEFGH2345")
        self.assertGreater(self.time.now - start, w.ROUND_S + 300 + w.IDLE_S)

    def test_a_choice_is_joined(self):
        sleep = self.time.sleep

        def sleep_then_choose(seconds):
            sleep(seconds)
            with w.state_lock:
                if w.state["open"]:
                    w.state["pending"] = ("Shop Floor", "correct horse", "wpa-psk")

        self.time.sleep = sleep_then_choose
        self.assertTrue(w.setup_round("wlan0", "SignForge-TEST", "ABCDEFGH2345"))
        self.assertEqual(self.calls, [("Shop Floor", "correct horse", "wpa-psk")])

    def test_a_portal_that_cannot_start_fails_the_round(self):
        with mock.patch.object(w, "portal_up", lambda: None):
            self.assertFalse(w.setup_round("wlan0", "SignForge-TEST", "ABCDEFGH2345"))
        self.assertEqual(w.state["phase"], "failed")

    def test_a_cable_ends_the_round(self):
        with mock.patch.object(w, "online", lambda: True):
            self.assertTrue(w.setup_round("wlan0", "SignForge-TEST", "ABCDEFGH2345"))
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()

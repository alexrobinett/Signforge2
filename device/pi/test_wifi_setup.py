"""wifi_setup.py's parsing and its handling of what a phone sends. Run: python3 -m unittest discover -s device/pi"""
import http.client
import unittest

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

    def test_passphrase_escapes(self):
        self.assertIn("psk=a\\\\b12345\n", w.keyfile("n", "a\\b12345"))
        self.assertIn("psk=\\s leading\n", w.keyfile("n", "  leading"))


class Choice(unittest.TestCase):
    networks = [{"ssid": "Shop Floor", "signal": 80, "key_mgmt": "wpa-psk"}]

    def test_a_listed_network_and_a_passphrase(self):
        picked = ("Shop Floor", "correct horse", "wpa-psk")
        self.assertEqual(w.choice("ssid=Shop+Floor&psk=correct+horse", self.networks), (picked, ""))

    def test_a_network_that_was_not_scanned_is_refused(self):
        picked, error = w.choice("ssid=Elsewhere&psk=correct+horse", self.networks)
        self.assertIsNone(picked)
        self.assertTrue(error)

    def test_a_form_with_too_many_fields_is_refused(self):
        picked, error = w.choice("a=1&b=2&c=3&d=4&e=5", self.networks)
        self.assertIsNone(picked)
        self.assertTrue(error)

    def test_a_bad_passphrase_is_refused(self):
        picked, error = w.choice("ssid=Shop+Floor&psk=short", self.networks)
        self.assertIsNone(picked)
        self.assertTrue(error)


class Pages(unittest.TestCase):
    def test_a_network_name_is_escaped_in_the_form(self):
        page = w.portal_form([{"ssid": '<script>"x"</script>', "signal": 50, "key_mgmt": "wpa-psk"}])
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
        w.set_state(phase="hotspot", networks=[{"ssid": "Shop Floor", "signal": 80, "key_mgmt": "wpa-psk"}], pending=None)
        self.server = w.serve("127.0.0.1", 0, w.Portal)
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
        self.assertEqual(self.request("POST", "/join", w.AP_ADDR, "ssid=Shop+Floor&psk=correct+horse").status, 200)
        self.request("POST", "/join", w.AP_ADDR, "ssid=Shop+Floor&psk=another+password").read()
        self.assertEqual(w.state["pending"], ("Shop Floor", "correct horse", "wpa-psk"))

    def test_a_post_for_another_host_is_refused(self):
        self.assertEqual(self.request("POST", "/join", "evil.example", "ssid=Shop+Floor&psk=correct+horse").status, 400)
        self.assertIsNone(w.state["pending"])

    def test_a_refused_choice_is_not_kept(self):
        self.assertEqual(self.request("POST", "/join", w.AP_ADDR, "ssid=Elsewhere&psk=correct+horse").status, 400)
        self.assertIsNone(w.state["pending"])


if __name__ == "__main__":
    unittest.main()

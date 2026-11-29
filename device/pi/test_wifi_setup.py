"""wifi_setup.py's parsing and its handling of what a phone sends. Run: python3 -m unittest discover -s device/pi"""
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
        self.assertEqual(w.parse_scan(out), [{"ssid": "Shop", "signal": 80}, {"ssid": "Cafe", "signal": 65}])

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
    networks = [{"ssid": "Shop Floor", "signal": 80}]

    def test_a_listed_network_and_a_passphrase(self):
        self.assertEqual(w.choice("ssid=Shop+Floor&psk=correct+horse", self.networks), (("Shop Floor", "correct horse"), ""))

    def test_a_network_that_was_not_scanned_is_refused(self):
        picked, error = w.choice("ssid=Elsewhere&psk=correct+horse", self.networks)
        self.assertIsNone(picked)
        self.assertTrue(error)

    def test_a_bad_passphrase_is_refused(self):
        picked, error = w.choice("ssid=Shop+Floor&psk=short", self.networks)
        self.assertIsNone(picked)
        self.assertTrue(error)


class Pages(unittest.TestCase):
    def test_a_network_name_is_escaped_in_the_form(self):
        page = w.portal_form([{"ssid": '<script>"x"</script>', "signal": 50}])
        self.assertNotIn("<script>", page)

    def test_the_qr_text(self):
        self.assertEqual(w.wifi_qr("SignForge-AB2C", "ABCD2345"), "WIFI:T:WPA;S:SignForge-AB2C;P:ABCD2345;;")


if __name__ == "__main__":
    unittest.main()

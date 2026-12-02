"""host.py's check for the services that spoil a run: python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'"""
import os, shutil, tempfile, unittest
from unittest import mock
from host import spoilers_running


def systemctl(states):
    """A PATH holding a systemctl that answers is-active with these states, one a line, as systemd does."""
    d = tempfile.mkdtemp()
    with open(os.path.join(d, "systemctl"), "w") as fh:
        fh.write("#!/bin/sh\nprintf '%s\\n' " + " ".join(states) + "\n")
    os.chmod(os.path.join(d, "systemctl"), 0o755)
    return {"PATH": d + os.pathsep + os.environ["PATH"]}


class Spoilers(unittest.TestCase):
    def test_names_the_ones_running(self):
        with mock.patch.dict(os.environ, systemctl(["active", "inactive"])):
            self.assertEqual(spoilers_running(), ["signforge-supervisor"])

    def test_none_running(self):
        with mock.patch.dict(os.environ, systemctl(["inactive", "inactive"])):
            self.assertEqual(spoilers_running(), [])

    def test_a_desktop_without_systemd(self):
        d = tempfile.mkdtemp()  # a shell and no systemctl
        os.symlink(shutil.which("sh"), os.path.join(d, "sh"))
        with mock.patch.dict(os.environ, {"PATH": d}):
            self.assertEqual(spoilers_running(), [])


if __name__ == "__main__":
    unittest.main()

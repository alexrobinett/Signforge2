"""tune.sh's edits to the boot files, run against fixture copies of cmdline.txt and config.txt under a temporary root,
with sudo and systemctl faked: no Pi, no root.

Run from the repo root: python3 -m unittest discover -s device/pi -p 'test_*.py'
"""
import os, subprocess, tempfile, textwrap, unittest

TUNE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tune.sh")
SESSIONS = "[Unit]\nAfter=remote-fs.target nss-user-lookup.target network.target home.mount\n"
STOCK_CMDLINE = "console=serial0,115200 console=tty1 root=PARTUUID=1-02 rootfstype=ext4 fsck.repair=yes rootwait\n"
DECODER_MEMORY = "# >>> signforge decoder memory (device/pi/tune.sh, #763)\n[all]\ngpu_mem=128\n# <<< signforge decoder memory\n"


class Tune(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.boot = os.path.join(self.root, "boot/firmware")
        for d in ("boot/firmware", "etc/udev/rules.d", "etc/systemd/system", "usr/lib/systemd/system", "bin"):
            os.makedirs(os.path.join(self.root, d))
        self.write("usr/lib/systemd/system/systemd-user-sessions.service", SESSIONS)
        self.fake("sudo", 'exec "$@"')
        self.fake("systemctl", "exit 0")
        # A real sync flushes the whole machine's disks, up to a second a call; these files need none.
        self.fake("sync", "exit 0")

    def write(self, path, text):
        with open(os.path.join(self.root, path), "w", newline="") as f:
            f.write(text)

    def read(self, name):
        with open(os.path.join(self.boot, name), newline="") as f:
            return f.read()

    def fake(self, name, body):
        path = os.path.join(self.root, "bin", name)
        self.write(path, "#!/bin/sh\n" + textwrap.dedent(body) + "\n")
        os.chmod(path, 0o755)

    def boot_files(self, cmdline, config):
        self.write("boot/firmware/cmdline.txt", cmdline)
        self.write("boot/firmware/config.txt", config)

    def tune(self, *args, check=True):
        env = dict(os.environ, PATH=os.path.join(self.root, "bin") + ":" + os.environ["PATH"], SIGNFORGE_TUNE_ROOT=self.root)
        return subprocess.run(["sh", TUNE, *args], env=env, capture_output=True, text=True, check=check)

    def test_apply_then_undo_restores_the_stock_boot_files(self):
        config = "dtparam=audio=on\n[all]\n"
        self.boot_files(STOCK_CMDLINE, config)
        self.tune()
        self.assertEqual(self.read("cmdline.txt"), "console=tty1 root=PARTUUID=1-02 rootfstype=ext4 fsck.repair=yes rootwait cloud-init=disabled quiet\n")
        self.tune("--overclock")
        self.tune("--overclock")
        self.assertEqual(self.read("config.txt").count("arm_freq=2000"), 1)
        self.tune("--undo")
        self.assertEqual(self.read("cmdline.txt"), STOCK_CMDLINE)
        self.assertEqual(self.read("config.txt"), config)

    # Finding 1: config.txt without a final newline.
    def test_overclock_on_a_config_without_a_final_newline_comes_out_whole(self):
        config = "dtparam=audio=on\nkernel=kernel8.img"
        self.boot_files(STOCK_CMDLINE, config)
        self.tune("--overclock")
        self.assertIn("kernel=kernel8.img\n", self.read("config.txt"))
        self.tune("--undo")
        self.assertEqual(self.read("config.txt"), config)

    # Finding 2: an interruption while config.txt is written leaves the old file.
    def test_an_interrupted_write_leaves_config_txt_as_it_was(self):
        config = "dtparam=audio=on\n"
        self.boot_files(STOCK_CMDLINE, config)
        # tee dies after two lines whenever it writes config.txt or a file beside it named after it.
        self.fake("tee", """\
            [ "$1" = -a ] && { shift; exec 3>>"$1"; } || exec 3>"$1"
            case "$1" in *config.txt*) head -n 2 >&3; exit 1 ;; esac
            exec cat >&3""")
        self.assertNotEqual(self.tune("--overclock", check=False).returncode, 0)
        self.assertEqual(self.read("config.txt"), config)

    # Finding 2: what an interrupted earlier version left is cleared, and nothing after it.
    def test_a_half_written_block_is_removed_without_the_lines_after_it(self):
        self.boot_files(STOCK_CMDLINE, "dtparam=audio=on\n# >>> signforge overclock (device/pi/tune.sh --overclock)\narm_freq=2000\nkernel=kernel8.img\n")
        self.tune()
        self.assertEqual(self.read("config.txt"), "dtparam=audio=on\nkernel=kernel8.img\n" + DECODER_MEMORY)

    # Finding 3: undo leaves the serial console as it found it.
    def test_undo_does_not_add_a_serial_console_that_was_not_there(self):
        cmdline = "console=tty1 root=PARTUUID=1-02 rootwait\n"
        self.boot_files(cmdline, "")
        self.tune()
        self.tune("--undo")
        self.assertEqual(self.read("cmdline.txt"), cmdline)

    # Finding 3: a serial console at the end of the line is taken out too.
    def test_a_serial_console_at_the_end_of_the_line_is_removed(self):
        self.boot_files("console=tty1 root=PARTUUID=1-02 rootwait cloud-init=disabled quiet console=serial0,115200\n", "")
        self.tune()
        self.assertNotIn("serial0", self.read("cmdline.txt"))

    # Finding 4: the block applies to every Pi, whatever section config.txt ends in.
    def test_the_overclock_is_not_left_in_a_conditional_section(self):
        config = "dtparam=audio=on\n[cm4]\notg_mode=1\n"
        self.boot_files(STOCK_CMDLINE, config)
        self.tune("--overclock")
        after = self.read("config.txt")
        self.assertLess(after.index("[all]"), after.index("arm_freq=2000"))
        self.assertLess(after.index("[cm4]"), after.index("[all]"))
        self.tune()
        self.assertEqual(self.read("config.txt"), config + DECODER_MEMORY)

    # #763: every Pi gets the decoder's memory, once, outside any conditional section; undo takes it out.
    def test_the_decoder_memory_is_set_once_for_every_pi(self):
        config = "dtparam=audio=on\n[cm4]\notg_mode=1\n"
        self.boot_files(STOCK_CMDLINE, config)
        self.tune()
        self.tune("--overclock")
        self.tune()
        self.assertEqual(self.read("config.txt"), config + DECODER_MEMORY)
        self.tune("--undo")
        self.assertEqual(self.read("config.txt"), config)


if __name__ == "__main__":
    unittest.main()

"""The supervisor's output mode watch (#511, #558) and its player watch, against a faked wlr-randr and systemctl and
the monotonic time passed in: no Pi, no clock.

Run from the repo root: python3 -m unittest discover -s device/pi -p 'test_*.py'
"""
import base64, contextlib, importlib.util, io, json, os, sys, tempfile, threading, unittest
from unittest import mock

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


class Contended:
    """A lock that says when a second thread asks for it while it is held, so a test waits on that, not on a time."""

    def __init__(self):
        self.inner = threading.Lock()
        self.contended = threading.Event()

    def __enter__(self):
        if not self.inner.acquire(blocking=False):
            self.contended.set()
            self.inner.acquire()
        return self

    def __exit__(self, *exc):
        self.inner.release()

# The supervisor makes its token under ~/signforge as it loads: a home of its own for the tests.
HOME = tempfile.mkdtemp()
os.makedirs(os.path.join(HOME, "signforge"))
with mock.patch.dict(os.environ, {"HOME": HOME}):
    sys.path.insert(0, os.path.dirname(__file__))
    import supervisor


class Panel:
    """wlr-randr on one output: `takes` says whether a set of the mode sticks; `says`, when given, is the set's error."""

    def __init__(self, mode, takes=True, says=None):
        self.mode, self.takes, self.says, self.sets = mode, takes, says, 0

    def run(self, *cmd, timeout=10, env=None):
        if cmd == ("wlr-randr",):
            if self.mode is None:
                return 0, 'HDMI-A-1 "Panel"\n  Enabled: yes\n  Modes:\n'
            w, rest = self.mode.split("x")
            h, hz = rest.split("@")
            return 0, f'HDMI-A-1 "Panel"\n  Enabled: yes\n  Modes:\n    {w}x{h} px, {hz}.000000 Hz (preferred, current)\n'
        if cmd[:3] == ("wlr-randr", "--output", "HDMI-A-1") and cmd[3] == "--mode":
            self.sets += 1
            if self.takes:
                self.mode = cmd[4]
            return (1, self.says) if self.says else (0, "")
        raise AssertionError(f"unexpected command {cmd}")


class Stop(BaseException):
    """Ends a watch loop from its sleep: not an Exception, so the loop's catch-all lets it through."""


class ModeWatch(unittest.TestCase):
    def setUp(self):
        runtime = tempfile.mkdtemp()
        open(os.path.join(runtime, "wayland-0"), "w").close()
        self.patches = [
            mock.patch.dict(supervisor.env, {"XDG_RUNTIME_DIR": runtime}),
            mock.patch.dict(supervisor.state, {"on": True}),
            mock.patch.object(supervisor, "mode_watch", supervisor.ModeWatch()),
            mock.patch.object(supervisor.watchdog, "state", supervisor.Idle()),
            mock.patch.dict(supervisor.mode_errors, {"count": 0, "next_log": 0.0}),
        ]
        for p in self.patches:
            p.start()
        supervisor.state.pop("output", None)
        self.log = io.StringIO()
        self.addCleanup(lambda: [p.stop() for p in self.patches])

    def check(self, panel, now, run=None):
        with mock.patch.object(supervisor, "run", run or panel.run), contextlib.redirect_stdout(self.log):
            supervisor.check_mode(now)
        return supervisor.state.get("output")

    def test_sets_a_panel_back_and_counts_the_set_that_took(self):
        panel = Panel("3840x2160@60")
        self.assertEqual(self.check(panel, 0), {"mode": "1920x1080@60", "resets": 1})
        self.assertEqual(self.check(panel, 60), {"mode": "1920x1080@60", "resets": 1})
        self.assertEqual(panel.sets, 1)
        self.assertIn("output at 3840x2160@60, not 1920x1080@60: set back", self.log.getvalue())

    def test_backs_off_from_a_panel_that_refuses_the_mode_and_reports_its_own(self):
        panel = Panel("3840x2160@30", takes=False)
        for minute in range(supervisor.MODE_TRIES):
            self.assertEqual(self.check(panel, minute * 60), {"mode": "3840x2160@30", "resets": 0})
        self.assertEqual(panel.sets, supervisor.MODE_TRIES)
        self.assertIn("stuck at 3840x2160@30, next try in 60 min", self.log.getvalue())
        # An hour of checks: read and reported, never set.
        last = (supervisor.MODE_TRIES - 1) * 60
        for minute in range(1, 60):
            self.assertEqual(self.check(panel, last + minute * 60), {"mode": "3840x2160@30", "resets": 0})
        self.assertEqual(panel.sets, supervisor.MODE_TRIES)
        # Then once more; a panel switched back that now takes it is set back and counted.
        panel.takes = True
        self.assertEqual(self.check(panel, last + supervisor.MODE_RETRY_S), {"mode": "1920x1080@60", "resets": 1})
        self.assertEqual(panel.sets, supervisor.MODE_TRIES + 1)
        self.assertEqual(supervisor.mode_watch.state, supervisor.Holding())

    def stuck(self, panel):
        """`panel` refused the mode MODE_TRIES times, a minute apart: the watch waits an hour. The last check's time."""
        for minute in range(supervisor.MODE_TRIES):
            self.check(panel, minute * 60)
        self.assertEqual(supervisor.mode_watch.state.at, panel.mode)
        return (supervisor.MODE_TRIES - 1) * 60

    def test_a_panel_back_at_another_mode_is_set_at_once_not_after_the_hour(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        # A hotplug brings it back at 4K 60 Hz, and now it takes the mode: set at the next check (review of #560).
        panel.mode, panel.takes = "3840x2160@60", True
        self.assertEqual(self.check(panel, last + 60), {"mode": "1920x1080@60", "resets": 1})
        self.assertEqual(panel.sets, supervisor.MODE_TRIES + 1)

    def test_a_panel_unplugged_and_plugged_back_at_its_own_mode_is_set_at_once(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        panel.mode = None
        self.check(panel, last + 60)
        self.assertEqual(panel.sets, supervisor.MODE_TRIES)
        panel.mode, panel.takes = "3840x2160@30", True
        self.assertEqual(self.check(panel, last + 120), {"mode": "1920x1080@60", "resets": 1})

    def test_no_reading_reports_no_mode_until_one_comes_back(self):
        panel = Panel("1920x1080@60")
        self.assertEqual(self.check(panel, 0), {"mode": "1920x1080@60", "resets": 0})
        # Unplugged, or its input switched away: no mode, not the last one, so the heartbeat sends none (#692).
        panel.mode = None
        self.assertIsNone(self.check(panel, 60))
        panel.mode = "1920x1080@60"
        self.assertEqual(self.check(panel, 120), {"mode": "1920x1080@60", "resets": 0})
        self.assertEqual(panel.sets, 0)

    def test_the_same_mode_still_waits_out_the_hour(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        self.check(panel, last + 60)
        self.assertEqual(panel.sets, supervisor.MODE_TRIES)

    def refuse(self, panel, start, count):
        """`count` checks a minute apart from `start`, each setting `panel`, which refuses: the time of the next."""
        for minute in range(count):
            sets = panel.sets
            self.check(panel, start + minute * 60)
            self.assertEqual(panel.sets, sets + 1)
        return start + count * 60

    def test_a_reading_at_the_mode_ends_a_run_of_refused_sets(self):
        panel = Panel("3840x2160@30", takes=False)
        now = self.refuse(panel, 0, supervisor.MODE_TRIES - 1)
        panel.mode = "1920x1080@60"
        self.assertEqual(self.check(panel, now), {"mode": "1920x1080@60", "resets": 0})
        panel.mode = "3840x2160@30"
        now = self.refuse(panel, now + 60, supervisor.MODE_TRIES - 1)
        self.assertNotIn("stuck", self.log.getvalue())
        self.refuse(panel, now, 1)
        self.assertIn("stuck at 3840x2160@30", self.log.getvalue())

    def test_no_reading_ends_a_run_of_refused_sets(self):
        panel = Panel("3840x2160@30", takes=False)
        now = self.refuse(panel, 0, supervisor.MODE_TRIES - 1)
        panel.mode = None
        self.check(panel, now)
        panel.mode = "3840x2160@30"
        self.refuse(panel, now + 60, supervisor.MODE_TRIES - 1)
        self.assertNotIn("stuck", self.log.getvalue())

    def test_another_mode_while_sets_are_refused_goes_on_counting(self):
        panel = Panel("3840x2160@30", takes=False)
        now = self.refuse(panel, 0, supervisor.MODE_TRIES - 1)
        panel.mode = "3840x2160@60"
        self.refuse(panel, now, 1)
        self.assertIn("stuck at 3840x2160@60, next try in 60 min", self.log.getvalue())
        self.check(panel, now + 60)
        self.assertEqual(panel.sets, supervisor.MODE_TRIES)

    def test_a_reading_at_the_mode_ends_the_wait(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        panel.mode = "1920x1080@60"
        self.assertEqual(self.check(panel, last + 60), {"mode": "1920x1080@60", "resets": 0})
        panel.mode = "3840x2160@30"
        self.refuse(panel, last + 120, 1)

    def test_a_try_after_the_hour_that_is_refused_waits_another_hour(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        self.refuse(panel, last + supervisor.MODE_RETRY_S, 1)
        self.assertEqual(self.log.getvalue().count("stuck at 3840x2160@30, next try in 60 min"), 2)
        for minute in range(1, 60):
            self.check(panel, last + supervisor.MODE_RETRY_S + minute * 60)
        self.assertEqual(panel.sets, supervisor.MODE_TRIES + 1)
        self.refuse(panel, last + 2 * supervisor.MODE_RETRY_S, 1)

    def test_after_a_try_after_the_hour_takes_a_panel_that_refuses_another_mode_is_backed_off_again(self):
        panel = Panel("3840x2160@30", takes=False)
        last = self.stuck(panel)
        panel.takes = True
        self.check(panel, last + supervisor.MODE_RETRY_S)
        # Before the next check the panel brings its own mode back, then another, and refuses both.
        panel.mode, panel.takes = "3840x2160@30", False
        now = self.refuse(panel, last + supervisor.MODE_RETRY_S + 60, 1)
        panel.mode = "3840x2160@60"
        now = self.refuse(panel, now, supervisor.MODE_TRIES - 1)
        self.assertIn("stuck at 3840x2160@60, next try in 60 min", self.log.getvalue())
        sets = panel.sets
        self.check(panel, now)
        self.assertEqual(panel.sets, sets)

    def test_a_set_that_leaves_no_reading_is_refused_and_reports_the_mode_before_it(self):
        panel = Panel("3840x2160@30")

        def unplugged_by_the_set(*cmd, timeout=10, env=None):
            rc, out = panel.run(*cmd, timeout=timeout, env=env)
            if "--mode" in cmd:
                panel.mode = None
            return rc, out

        self.assertEqual(self.check(panel, 0, unplugged_by_the_set), {"mode": "3840x2160@30", "resets": 0})
        self.assertEqual(self.log.getvalue(), "output at 3840x2160@30, not 1920x1080@60: set back, still 3840x2160@30\n")

    def test_a_set_that_fails_logs_why(self):
        panel = Panel("3840x2160@30", takes=False, says="  no such mode \n")
        self.assertEqual(self.check(panel, 0), {"mode": "3840x2160@30", "resets": 0})
        self.assertEqual(self.log.getvalue(), "output at 3840x2160@30, not 1920x1080@60: set back, still 3840x2160@30 (no such mode)\n")

    def test_a_set_that_reports_an_error_but_takes_is_counted(self):
        panel = Panel("3840x2160@30", says="slow to answer")
        self.assertEqual(self.check(panel, 0), {"mode": "1920x1080@60", "resets": 1})
        self.assertEqual(self.log.getvalue(), "output at 3840x2160@30, not 1920x1080@60: set back (slow to answer)\n")

    def test_reads_and_sets_nothing_while_the_panel_is_off(self):
        supervisor.state["on"] = False
        self.assertIsNone(self.check(Panel("3840x2160@30"), 0, lambda *cmd, **kw: self.fail(f"ran {cmd}")))

    def test_sf_mode_preferred_holds_no_mode(self):
        spec = importlib.util.spec_from_file_location("supervisor_preferred", supervisor.__file__)
        preferred = importlib.util.module_from_spec(spec)
        with mock.patch.dict(os.environ, {"HOME": HOME, "SF_MODE": "preferred"}):
            spec.loader.exec_module(preferred)
        self.assertIsNone(preferred.MODE)

    def signal_on(self):
        calls = []

        def run(*cmd, timeout=10, env=None):
            calls.append(cmd)
            return 0, 'HDMI-A-1 "Panel"\n'

        with mock.patch.object(supervisor, "run", run):
            self.assertEqual(supervisor.signal(True), "ok")
        return calls[-1]

    def test_the_signal_comes_on_at_the_mode_held(self):
        self.assertEqual(self.signal_on(), ("wlr-randr", "--output", "HDMI-A-1", "--on", "--mode", "1920x1080@60"))

    def test_with_no_mode_held_the_signal_comes_on_at_the_panel_s_preferred_mode(self):
        with mock.patch.object(supervisor, "MODE", None):
            self.assertEqual(self.signal_on(), ("wlr-randr", "--output", "HDMI-A-1", "--on", "--preferred"))

    def test_with_the_signal_not_used_the_output_is_left_alone(self):
        calls = []
        with mock.patch.object(supervisor, "USE_SIGNAL", False), mock.patch.object(supervisor, "run", lambda *cmd, **kw: calls.append(cmd) or (0, "")):
            self.assertEqual(supervisor.signal(False), "not used")
            self.assertEqual(supervisor.signal(True), "not used")
        self.assertEqual(calls, [])

    def test_with_no_mode_held_a_check_reports_the_panel_s_mode_and_never_sets_one(self):
        panel = Panel("3840x2160@60")
        with mock.patch.object(supervisor, "MODE", None):
            for minute in range(supervisor.MODE_TRIES + 1):
                self.assertEqual(self.check(panel, minute * 60), {"mode": "3840x2160@60", "resets": 0})
        self.assertEqual(panel.sets, 0)
        self.assertEqual(self.log.getvalue(), "")

    def test_drops_the_reading_goes_on_and_logs_a_lasting_failure_once_an_hour(self):
        supervisor.state["output"] = {"mode": "1920x1080@60", "resets": 0}
        panel = Panel("1920x1080@60")
        # Each check a minute apart on the monotonic clock: 61 that fail, then one that works.
        minutes = iter(range(0, 63 * 60, 60))
        checks = iter([*["fail"] * 61, "works", "stop"])
        broken_now = {"on": True}

        def sleep(_):
            step = next(checks)
            if step == "stop":
                raise Stop()
            broken_now["on"] = step == "fail"

        def run(*cmd, timeout=10, env=None):
            if broken_now["on"]:
                raise RuntimeError("wlr-randr went away")
            return panel.run(*cmd, timeout=timeout, env=env)

        with (
            mock.patch.object(supervisor, "run", run),
            mock.patch.object(supervisor.time, "sleep", sleep),
            mock.patch.object(supervisor.time, "monotonic", lambda: next(minutes)),
            contextlib.redirect_stdout(self.log),
        ):
            with self.assertRaises(Stop):
                supervisor.watch_mode()
        lines = self.log.getvalue().splitlines()
        # The first failure, the one an hour later (the 61st), and the check that worked again.
        self.assertEqual(
            lines,
            [
                "mode check failed (1 in a row): RuntimeError('wlr-randr went away')",
                "mode check failed (61 in a row): RuntimeError('wlr-randr went away')",
                "mode check works again, after 61 that failed",
            ],
        )
        self.assertEqual(supervisor.state["output"], {"mode": "1920x1080@60", "resets": 0})

    def test_the_player_watch_logs_a_failure_and_goes_on(self):
        sleeps = iter([None, None, Stop()])

        def sleep(_):
            step = next(sleeps)
            if step:
                raise step

        def broken(*cmd, timeout=10):
            raise RuntimeError("systemctl went away")

        with (
            mock.patch.object(supervisor.watchdog, "state", supervisor.Waiting(-10_000.0, 0)),
            mock.patch.object(supervisor, "run", broken),
            mock.patch.object(supervisor.time, "sleep", sleep),
            contextlib.redirect_stdout(self.log),
        ):
            with self.assertRaises(Stop):
                supervisor.watch_player()
        # Both checks ran: the first failure did not end the watch.
        self.assertEqual(self.log.getvalue().count("player check failed: RuntimeError('systemctl went away')"), 2)


class PlayerWatch(unittest.TestCase):
    """The watchdog at times passed in: a kiosk restart that fails, tried again a bounded number of times (review of
    #560), and a kiosk that hangs as it starts, before its first beat."""

    def setUp(self):
        # A beat at 0.
        p = mock.patch.object(supervisor.watchdog, "state", supervisor.Waiting(float(supervisor.STALE_S), 0))
        p.start()
        self.addCleanup(p.stop)
        self.log = io.StringIO()

    def check(self, answers, now):
        """One check at `now`, systemctl answering the next of `answers`: the restarts it asked for."""
        asked = []

        def run(*cmd, timeout=10):
            asked.append(cmd)
            return answers.pop(0)

        with mock.patch.object(supervisor, "run", run), contextlib.redirect_stdout(self.log):
            supervisor.check_player(now)
        return len(asked)

    def test_retries_a_failed_restart_before_the_next_beat_until_it_takes(self):
        stale = supervisor.STALE_S + 1
        answers = [(1, "Failed to restart: busy"), (0, "")]
        self.assertEqual(self.check(answers, stale), 1)
        self.assertEqual(self.check(answers, stale + supervisor.RESTART_RETRY_S - 1), 0)
        self.assertEqual(self.check(answers, stale + supervisor.RESTART_RETRY_S), 1)
        # The restart that took has its start's grace for a first beat.
        self.assertEqual(self.check(answers, stale + supervisor.RESTART_RETRY_S + supervisor.START_GRACE_S), 0)
        self.assertIn(f"kiosk restart failed (1 of {supervisor.RESTART_TRIES}): Failed to restart: busy; next try in", self.log.getvalue())
        self.assertIn("kiosk restart queued", self.log.getvalue())

    def test_stops_after_restart_tries_until_the_player_beats(self):
        answers = [(1, "denied")] * (supervisor.RESTART_TRIES + 1)
        at = supervisor.STALE_S + 1
        tries = 0
        for _ in range(supervisor.RESTART_TRIES + 2):
            tries += self.check(answers, at)
            at += supervisor.RESTART_RETRY_S
        self.assertEqual(tries, supervisor.RESTART_TRIES)
        self.assertIn("no more tries until the player beats", self.log.getvalue())

    def test_restarts_a_kiosk_that_hangs_as_it_starts_then_waits_for_a_beat(self):
        # The supervisor starts at 0; Chromium hangs before the player's first beat, every time.
        supervisor.watchdog.step("started", 0.0)
        answers = [(0, "")] * supervisor.QUIET_RESTARTS
        self.assertEqual(self.check(answers, supervisor.START_GRACE_S), 0)
        at, tries = supervisor.START_GRACE_S + 1, 0
        for _ in range(supervisor.QUIET_RESTARTS + 2):
            tries += self.check(answers, at)
            at += supervisor.START_GRACE_S + 1
        # Restarted QUIET_RESTARTS times, each with its grace, then left for a beat: never in a loop.
        self.assertEqual(tries, supervisor.QUIET_RESTARTS)
        self.assertIn(f"{supervisor.QUIET_RESTARTS} in a row with no beat: no more until the player beats", self.log.getvalue())
        self.assertEqual(supervisor.watchdog.state, supervisor.Idle())


class WatchdogStep(unittest.TestCase):
    """Every watchdog state against every event, as plain calls to step(): no systemctl, no clock (#668)."""

    def test_every_state_against_every_event(self):
        W, R, I = supervisor.Waiting, supervisor.Retrying, supervisor.Idle
        grace, stale, retry = supervisor.START_GRACE_S, supervisor.STALE_S, supervisor.RESTART_RETRY_S
        quiet_last, tries_last = supervisor.QUIET_RESTARTS - 1, supervisor.RESTART_TRIES - 1
        # (state, event, now): (the state after, the action).
        table = {
            (W(100, 1), "started", 50): (W(50 + grace, 0), None),
            (R(100, 1, 1), "started", 50): (W(50 + grace, 0), None),
            (I(), "started", 50): (W(50 + grace, 0), None),
            (W(100, 1), "beat", 50): (W(50 + stale, 0), None),
            (R(100, 1, 1), "beat", 50): (W(50 + stale, 0), None),
            (I(), "beat", 50): (W(50 + stale, 0), None),
            # An update's restart gives the new player a start's grace and drops a pending retry.
            (W(100, 1), "update_restart", 50): (W(50 + grace, 1), None),
            (R(100, 1, 1), "update_restart", 50): (W(50 + grace, 1), None),
            (I(), "update_restart", 50): (W(50 + grace, 0), None),
            (W(100, 1), "tick", 100): (W(100, 1), None),
            (W(100, 1), "tick", 101): (W(100, 1), "restart"),
            (R(100, 1, 1), "tick", 99): (R(100, 1, 1), None),
            (R(100, 1, 1), "tick", 100): (R(100, 1, 1), "restart"),
            (I(), "tick", 10_000): (I(), None),
            (W(100, 1), "restart_ok", 101): (W(101 + grace, 2), None),
            (W(100, quiet_last), "restart_ok", 101): (I(), None),
            (R(100, 1, 1), "restart_ok", 100): (W(100 + grace, 2), None),
            (I(), "restart_ok", 100): (I(), None),
            (W(100, 1), "restart_failed", 101): (R(101 + retry, 1, 1), None),
            (R(100, 1, 1), "restart_failed", 100): (R(100 + retry, 2, 1), None),
            (R(100, tries_last, 1), "restart_failed", 100): (I(), None),
            (I(), "restart_failed", 100): (I(), None),
        }
        for (state, event, now), want in table.items():
            with self.subTest(state=state, event=event, now=now):
                dog = supervisor.Watchdog()
                dog.state = state
                action = dog.step(event, now)
                self.assertEqual((dog.state, action), want)

    def test_refuses_an_event_it_does_not_know(self):
        with self.assertRaises(ValueError):
            supervisor.Watchdog().step("beep", 0.0)


class ModeWatchStep(unittest.TestCase):
    """Every mode watch state against every event, as plain calls to step(): no wlr-randr, no clock (#671)."""

    def test_every_state_against_every_event(self):
        H, R, S = supervisor.Holding, supervisor.Refusing, supervisor.Stuck
        held, own, other, retry = "1920x1080@60", "3840x2160@30", "3840x2160@60", supervisor.MODE_RETRY_S
        tries_last = supervisor.MODE_TRIES - 1
        # (state, event, mode, now): (the state after, the action, the resets added).
        table = {
            (H(), "read", held, 50): (H(), None, 0),
            (R(1), "read", held, 50): (H(), None, 0),
            (S(own, 100), "read", held, 50): (H(), None, 0),
            (H(), "read", None, 50): (H(), None, 0),
            (R(1), "read", None, 50): (H(), None, 0),
            (S(own, 100), "read", None, 50): (H(), None, 0),
            (H(), "read", own, 50): (H(), "set", 0),
            (R(1), "read", own, 50): (R(1), "set", 0),
            (S(own, 100), "read", own, 99): (S(own, 100), None, 0),
            (S(own, 100), "read", own, 100): (S(own, 100), "set", 0),
            # Stuck and now at another mode: set at once, its wait over.
            (S(own, 100), "read", other, 50): (H(), "set", 0),
            (H(), "set_ok", held, 50): (H(), None, 1),
            (R(1), "set_ok", held, 50): (H(), None, 1),
            (S(own, 100), "set_ok", held, 100): (H(), None, 1),
            (H(), "set_failed", own, 50): (R(1), None, 0),
            (R(1), "set_failed", own, 50): (R(2), None, 0),
            (R(tries_last), "set_failed", own, 50): (S(own, 50 + retry), None, 0),
            (S(own, 100), "set_failed", other, 100): (S(other, 100 + retry), None, 0),
        }
        for (state, event, mode, now), want in table.items():
            with self.subTest(state=state, event=event, mode=mode, now=now):
                watch = supervisor.ModeWatch()
                watch.state = state
                action = watch.step(event, mode, now)
                self.assertEqual((watch.state, action, watch.resets), want)

    def test_with_no_mode_held_a_reading_is_never_set(self):
        watch = supervisor.ModeWatch()
        with mock.patch.object(supervisor, "MODE", None):
            self.assertIsNone(watch.step("read", "3840x2160@60", 0.0))
        self.assertEqual(watch.state, supervisor.Holding())

    def test_refuses_an_event_it_does_not_know(self):
        with self.assertRaises(ValueError):
            supervisor.ModeWatch().step("beep", None, 0.0)


class Alive(unittest.TestCase):
    """POST /alive through the supervisor's own server, on a free port: the beat's release reaches the update channel (#628)."""

    class Updates:
        def __init__(self):
            self.beats = []

        def beat(self, release):
            self.beats.append(release)

        def alive_reply(self):
            return {"failedRelease": {"version": 42, "reason": "stopped"}}

    def setUp(self):
        self.server = supervisor.ThreadingHTTPServer(("127.0.0.1", 0), supervisor.Handler)
        # shutdown() waits out serve_forever's poll, half a second by default.
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.server_close)
        p = mock.patch.object(supervisor.watchdog, "state", supervisor.Idle())
        p.start()
        self.addCleanup(p.stop)

    def raw(self, path, length):
        """`path` POSTed with this Content-Length and no body, the connection left open: the reply's status line. A
        server that waits for a body the length does not promise never answers, and the read times out."""
        import socket

        with socket.create_connection(("127.0.0.1", self.server.server_port), timeout=5) as conn:
            conn.sendall(f"POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{supervisor.PORT}\r\nx-sf-token: {supervisor.TOKEN}\r\nContent-Length: {length}\r\n\r\n".encode())
            with conn.makefile("rb") as reply:
                return reply.readline().decode().strip()

    def alive(self, body):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        headers = {"Host": f"127.0.0.1:{supervisor.PORT}", "x-sf-token": supervisor.TOKEN}
        conn.request("POST", "/alive", body=body, headers=headers)
        res = conn.getresponse()
        return res.status, json.loads(res.read())

    def test_passes_the_beat_s_release_and_answers_with_the_release_rolled_back(self):
        updates = self.Updates()
        with mock.patch.object(supervisor, "updates", updates):
            self.assertEqual(self.alive(json.dumps({"version": "0.1.0+abc", "release": 42})), (200, {"failedRelease": {"version": 42, "reason": "stopped"}}))
            # A player before #628 beats with no body, and a hand-built one with no release: still beats, for no release's gate.
            self.assertEqual(self.alive(None), (200, {"failedRelease": {"version": 42, "reason": "stopped"}}))
            self.assertEqual(self.alive(json.dumps({"version": "0.1.0+abc"})), (200, {"failedRelease": {"version": 42, "reason": "stopped"}}))
            self.assertEqual(self.alive(json.dumps({"version": "0.1.0+abc", "release": "42"})), (200, {"failedRelease": {"version": 42, "reason": "stopped"}}))
        # A beat with no release, or one not a whole number, reaches the gate as None: an older build, still beating.
        self.assertEqual(updates.beats, [42, None, None, None])

    def test_refuses_a_negative_content_length_rather_than_read_until_the_client_closes(self):
        updates = self.Updates()
        with mock.patch.object(supervisor, "updates", updates):
            # Still a beat, for no release's gate.
            self.assertEqual(self.raw("/alive", -1), "HTTP/1.0 200 OK")
        self.assertEqual(updates.beats, [None])
        self.assertIsInstance(supervisor.watchdog.state, supervisor.Waiting)
        stored = os.path.join(HOME, "neg.credential")
        with mock.patch.object(supervisor, "CREDENTIAL_FILE", stored):
            self.assertEqual(self.raw("/credential", -1), "HTTP/1.0 400 Bad Request")
            self.assertEqual(self.raw("/credential", 4097), "HTTP/1.0 400 Bad Request")
        self.assertFalse(os.path.exists(stored))

    def test_a_beat_starts_the_count_of_quiet_restarts_again(self):
        supervisor.watchdog.state = supervisor.Waiting(0.0, supervisor.QUIET_RESTARTS - 1)
        with mock.patch.object(supervisor, "updates", None):
            self.alive(None)
        with mock.patch.object(supervisor, "run", return_value=(0, "")) as run, contextlib.redirect_stdout(io.StringIO()):
            supervisor.check_player(supervisor.watchdog.state.due + 1)
        # The player beat, then hung: its restart is the first in a row, so it is armed again.
        self.assertEqual(run.call_count, 1)
        self.assertIsInstance(supervisor.watchdog.state, supervisor.Waiting)

    def test_a_beat_during_a_watchdog_restart_waits_for_its_outcome_and_still_counts(self):
        # The last quiet restart: once it takes the watchdog is idle, so a beat it overwrote would leave none watching.
        supervisor.watchdog.state = supervisor.Waiting(0.0, supervisor.QUIET_RESTARTS - 1)
        beat = threading.Thread(target=self.alive, args=(None,))
        lock = Contended()

        def run(*cmd, timeout=10):
            beat.start()
            # The beat reaches the watchdog's lock and is held there until the restart's outcome is in. The wait ends when it
            # asks for the lock, not after a time; its bound only keeps a broken handler, which never asks, from hanging the run.
            self.assertTrue(lock.contended.wait(30))
            self.assertTrue(beat.is_alive())
            return 0, ""

        with (
            mock.patch.object(supervisor.watchdog, "lock", lock),
            mock.patch.object(supervisor, "updates", None),
            mock.patch.object(supervisor, "run", run),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            supervisor.check_player(1.0)
            beat.join()
        state = supervisor.watchdog.state
        self.assertIsInstance(state, supervisor.Waiting)
        self.assertEqual(state.quiet, 0)

    def test_drops_a_client_that_stalls_mid_request(self):
        import socket

        with mock.patch.object(supervisor.Handler, "timeout", 0.2), socket.create_connection(("127.0.0.1", self.server.server_port), timeout=5) as conn:
            conn.sendall(b"POST /alive HTTP/1.1\r\nHost: 127.0.0.1")
            # The server closes it; a handler that waited on forever would leave this read to time out.
            self.assertEqual(conn.recv(1024), b"")

    def test_answers_nothing_more_without_the_update_channel(self):
        with mock.patch.object(supervisor, "updates", None):
            self.assertEqual(self.alive(json.dumps({"version": "0.1.0+abc", "release": 42})), (200, {}))


B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


class Server(unittest.TestCase):
    """GET /server and POST /credential through the supervisor's own server, on a free port, with the credential file, the
    setup files and the image's default of their own (docs/proposals/screen-server.md)."""

    PLAYER = "http://127.0.0.1:8090"
    CREDENTIAL = "sfd_scr_1." + "a" * 43
    # A real key: the supervisor checks a pinned key is a point on the curve before it stores it.
    KEY = base64.b64encode(Ed25519PrivateKey.generate().public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
    PAIRED = "https://paired.example/v1/device"
    SETUP = "https://setup.example/v1/device"
    DEFAULT = "https://pair.example/v1/device"

    def setUp(self):
        self.server = supervisor.ThreadingHTTPServer(("127.0.0.1", 0), supervisor.Handler)
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.server_close)
        d = tempfile.mkdtemp()
        self.credential = os.path.join(d, "device.credential")
        self.setup_os, self.setup_pi = os.path.join(d, "server"), os.path.join(d, "signforge-server.txt")
        for p in (
            mock.patch.object(supervisor, "CREDENTIAL_FILE", self.credential),
            mock.patch.object(supervisor, "SETUP_FILES", (self.setup_os, self.setup_pi)),
            mock.patch.object(supervisor, "DEFAULT_SERVER", self.DEFAULT),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.log = io.StringIO()
        redirect = contextlib.redirect_stdout(self.log)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def request(self, method, path, body=None, headers=None):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request(method, path, body=body, headers={"Host": f"127.0.0.1:{supervisor.PORT}", **(headers or {})})
        res = conn.getresponse()
        return res.status, json.loads(res.read())

    def get_server(self, **headers):
        return self.request("GET", "/server", headers={"Origin": self.PLAYER, **headers})

    def post_credential(self, body):
        return self.request("POST", "/credential", json.dumps(body), {"x-sf-token": supervisor.TOKEN})

    def write(self, path, text):
        with open(path, "w") as f:
            f.write(text)

    def test_with_nothing_set_it_is_the_image_s_default(self):
        self.assertEqual(self.get_server(), (200, {"api": self.DEFAULT, "source": "default"}))

    def test_with_no_default_either_there_is_none(self):
        with mock.patch.object(supervisor, "DEFAULT_SERVER", None):
            self.assertEqual(self.get_server(), (404, {"error": "no server"}))

    def test_a_setup_file_outranks_the_default(self):
        # The FAT partition's file may come from any editor: a line ending of its own, or none.
        self.write(self.setup_pi, self.SETUP + "\r\n")
        self.assertEqual(self.get_server(), (200, {"api": self.SETUP, "source": "setup"}))
        self.write(self.setup_os, "https://os.example/v1/device")
        self.assertEqual(self.get_server(), (200, {"api": "https://os.example/v1/device", "source": "setup"}))

    def test_a_setup_file_that_is_not_a_device_api_is_passed_over_and_logged(self):
        for text in ("http://public.example/v1/device", "https://setup.example/v1/device?x=1", "setup.example", self.SETUP + "\n" + self.SETUP):
            self.write(self.setup_os, text)
            self.assertEqual(self.get_server(), (200, {"api": self.DEFAULT, "source": "default"}), text)
        self.assertIn(f"{self.setup_os} is not a device API base", self.log.getvalue())

    def test_a_setup_file_that_is_not_utf_8_is_passed_over(self):
        with open(self.setup_pi, "wb") as f:
            f.write(b"https://setup.example/v1/device\xff\xfe")
        self.assertEqual(self.get_server(), (200, {"api": self.DEFAULT, "source": "default"}))

    def test_a_setup_file_with_a_byte_order_mark_is_read(self):
        with open(self.setup_pi, "wb") as f:
            f.write(b"\xef\xbb\xbf" + self.SETUP.encode() + b"\r\n")
        self.assertEqual(self.get_server(), (200, {"api": self.SETUP, "source": "setup"}))

    def test_the_paired_credential_outranks_a_setup_file(self):
        self.write(self.setup_os, self.SETUP)
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED}), (200, {}))
        self.assertEqual(self.get_server(), (200, {"api": self.PAIRED, "source": "credential"}))
        # Revoked: back to the setup server, for a new code.
        self.assertEqual(self.request("DELETE", "/credential", headers={"x-sf-token": supervisor.TOKEN}), (200, {}))
        self.assertEqual(self.get_server(), (200, {"api": self.SETUP, "source": "setup"}))

    def test_a_credential_installed_by_hand_with_no_api_names_no_server(self):
        self.write(self.credential, self.CREDENTIAL + "\n")
        self.write(self.setup_os, self.SETUP)
        self.assertEqual(self.get_server(), (200, {"api": self.SETUP, "source": "setup"}))

    def test_answers_only_the_player_s_origin_on_this_host(self):
        for headers in ({"Origin": "null"}, {"Origin": "https://evil.example"}, {"Host": "evil.example"}, {"Host": f"127.0.0.1:{supervisor.PORT}.evil.example"}):
            self.assertEqual(self.get_server(**headers), (403, {"error": "forbidden"}), headers)
        self.assertEqual(self.request("GET", "/server"), (403, {"error": "forbidden"}))
        status, _ = self.get_server()
        self.assertEqual(status, 200)

    def test_keeps_a_release_key_from_an_https_api_with_its_credential(self):
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": self.KEY}), (200, {}))
        self.assertEqual(supervisor.load_credential(), (self.CREDENTIAL, self.PAIRED, self.KEY))
        self.assertEqual(os.stat(self.credential).st_mode & 0o777, 0o600)
        # Another pairing, with the image's key: the old server's key goes with its credential.
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.SETUP}), (200, {}))
        self.assertEqual(supervisor.load_credential(), (self.CREDENTIAL, self.SETUP, None))

    def test_refuses_a_release_key_from_an_http_api_as_the_contract_does(self):
        dev = "http://localhost:8787/v1/device"
        self.assertEqual(
            self.post_credential({"credential": self.CREDENTIAL, "api": dev, "releaseKey": self.KEY}), (400, {"error": "releaseKey needs an https api"})
        )
        self.assertFalse(os.path.exists(self.credential))
        # Without one, the development API's credential is stored; nor is a key written there by hand taken.
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": dev}), (200, {}))
        self.write(self.credential, f"{self.CREDENTIAL}\n{dev}\n{self.KEY}\n")
        self.assertEqual(supervisor.load_credential(), (self.CREDENTIAL, dev, None))

    def test_refuses_a_release_key_that_is_not_one_and_stores_nothing(self):
        for key in ("MCowBQYDK2VwAyEA", self.KEY[:-1], 42, "", None):
            self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": key})[0], 400, key)
        self.assertFalse(os.path.exists(self.credential))

    def test_refuses_a_release_key_shaped_as_one_that_is_no_ed25519_key_and_stores_nothing(self):
        # Each has the contract's shape, 60 characters of base64 SPKI DER; none is a key a release can be signed with.
        cases = {
            "not a point on the curve": "MCowBQYDK2VwAyEAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "the identity, which verifies forgeries": "MCowBQYDK2VwAyEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "a point of order 8": "MCowBQYDK2VwAyEAJuiVj8KyJ7BFw/SJ8u+Y8NXfrAXTxjM5sTgCiG1T/AU=",
            # The last character's low bit is padding, which canonical base64 leaves 0.
            "base64 that is not canonical": self.KEY[:-2] + B64[B64.index(self.KEY[-2]) | 1] + "=",
        }
        for why, key in cases.items():
            with self.subTest(why):
                status, body = self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": key})
                self.assertEqual(status, 400)
                self.assertTrue(body["error"].startswith("releaseKey is not a key a release can be signed with: "), body)
                self.assertFalse(os.path.exists(self.credential))

    def test_a_credential_stored_or_deleted_wakes_the_update_thread_to_follow_its_key(self):
        supervisor.credential_changed.clear()
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": self.KEY}), (200, {}))
        self.assertTrue(supervisor.credential_changed.is_set())
        supervisor.credential_changed.clear()
        self.assertEqual(self.request("DELETE", "/credential", headers={"x-sf-token": supervisor.TOKEN}), (200, {}))
        self.assertTrue(supervisor.credential_changed.is_set())
        # A credential refused wakes nothing.
        supervisor.credential_changed.clear()
        self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": "MCowBQYDK2VwAyEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="})
        self.assertFalse(supervisor.credential_changed.is_set())

    def test_a_screen_that_cannot_check_a_key_keeps_the_credential_without_it_and_says_so(self):
        # No `cryptography` on this screen: the import of the updater, which checks a key, fails.
        with mock.patch.dict(sys.modules, {"updater": None}):
            status, body = self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": self.KEY})
        self.assertEqual((status, body), (200, {"pinned": False}))
        self.assertEqual(supervisor.load_credential(), (self.CREDENTIAL, self.PAIRED, None))
        self.assertIn("release key not pinned: this screen cannot check one", self.log.getvalue())

    def test_storing_or_deleting_the_credential_takes_the_token_and_this_host(self):
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED}), (200, {}))
        stored = supervisor.load_credential()
        body = json.dumps({"credential": "sfd_scr_2." + "c" * 43, "api": self.SETUP, "releaseKey": self.KEY})
        for why, headers in (
            ("no token", {}),
            ("a wrong token", {"x-sf-token": "x" * len(supervisor.TOKEN)}),
            ("another host", {"x-sf-token": supervisor.TOKEN, "Host": "evil.example"}),
        ):
            with self.subTest(why):
                supervisor.credential_changed.clear()
                self.assertEqual(self.request("POST", "/credential", body, headers), (403, {"error": "forbidden"}))
                self.assertEqual(self.request("DELETE", "/credential", headers=headers), (403, {"error": "forbidden"}))
                self.assertEqual(supervisor.load_credential(), stored)
                self.assertFalse(supervisor.credential_changed.is_set())

    def test_the_update_thread_follows_a_changed_credential_at_once_not_at_its_next_poll(self):
        followed = threading.Event()

        class Stop(BaseException):
            pass

        class Updates:
            def poll(self):
                raise AssertionError("polled, not woken")

            def follow_credential(self):
                followed.set()
                raise Stop

        supervisor.credential_changed.clear()
        # A poll a day away: only the wake can reach the updater while the test waits.
        with (
            mock.patch.object(supervisor, "updater", mock.Mock(POLL_S=86_400), create=True),
            mock.patch.object(supervisor, "updates", Updates()),
        ):

            def watch():
                with contextlib.suppress(Stop):
                    supervisor.watch_updates()

            thread = threading.Thread(target=watch, daemon=True)
            thread.start()
            self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": self.KEY}), (200, {}))
            self.assertTrue(followed.wait(30), "the update thread was not woken")
            thread.join(30)
        self.assertFalse(supervisor.credential_changed.is_set())

    def test_the_updater_it_starts_reads_the_pinned_key_from_the_credential(self):
        home = tempfile.mkdtemp()
        pub = Ed25519PrivateKey.generate().public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)
        with open(os.path.join(home, "player-release.pub"), "wb") as f:
            f.write(pub)
        self.assertEqual(self.post_credential({"credential": self.CREDENTIAL, "api": self.PAIRED, "releaseKey": self.KEY}), (200, {}))
        with (
            mock.patch.object(supervisor, "RELEASE_KEY_FILE", os.path.join(home, "player-release.pub")),
            mock.patch.object(supervisor.os.path, "expanduser", lambda p: p.replace("~/signforge", home)),
        ):
            updates = supervisor.load_updater()
        self.assertEqual(updates.state["pinned"], self.KEY)
        self.assertEqual(self.request("DELETE", "/credential", headers={"x-sf-token": supervisor.TOKEN}), (200, {}))
        self.assertEqual(updates.follow_credential(), "pinned release key dropped")
        self.assertIsNone(updates.state["pinned"])


class Updates(unittest.TestCase):
    """What the supervisor gives the update channel (#628): the API with no redirects, a start that cannot fail, the
    watchdog disarmed across an update's restart, and a gate check that waits for no download."""

    def test_follows_no_redirect_so_the_credential_reaches_only_its_api(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        elsewhere = []

        class Other(BaseHTTPRequestHandler):
            def do_GET(self):
                elsewhere.append(self.headers.get("authorization"))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        other = ThreadingHTTPServer(("127.0.0.1", 0), Other)
        threading.Thread(target=other.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(other.shutdown)

        class Api(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{other.server_port}/stolen")
                self.end_headers()

            def log_message(self, *_):
                pass

        api = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=api.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(api.shutdown)
        held = ("sfd_secret", f"http://127.0.0.1:{api.server_port}/v1/device")
        with mock.patch.object(supervisor, "load_credential", return_value=held):
            self.assertEqual(supervisor.api_get("/player-release"), (302, b""))
        self.assertEqual(elsewhere, [])

    def test_names_itself_so_cloudflare_does_not_refuse_urllibs_agent(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        agents = []

        class Api(BaseHTTPRequestHandler):
            def do_GET(self):
                agents.append(self.headers.get("user-agent"))
                self.send_response(204)
                self.end_headers()

            def log_message(self, *_):
                pass

        api = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=api.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(api.shutdown)
        held = ("sfd_secret", f"http://127.0.0.1:{api.server_port}/v1/device")
        with mock.patch.object(supervisor, "load_credential", return_value=held):
            supervisor.api_get("/player-release")
        self.assertEqual(agents, [supervisor.USER_AGENT])

    def download(self, chunks, clock):
        """api_download against a fake API answering with `chunks`, one per read, on `clock`, the monotonic time."""
        import updater

        class Body:
            def __init__(self):
                self.left = list(chunks)

            def read1(self, _n):
                return self.left.pop(0) if self.left else b""

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        class Opener:
            def open(self, req, timeout):
                return Body()

        dest = os.path.join(tempfile.mkdtemp(), "t.tar.gz")
        held = ("sfd_secret", "https://api.test/v1/device")
        with (
            mock.patch.object(supervisor, "api_opener", Opener()),
            mock.patch.object(supervisor, "load_credential", return_value=held),
            mock.patch.object(supervisor, "updater", updater, create=True),
            mock.patch.object(supervisor.time, "monotonic", clock),
        ):
            supervisor.api_download("/player-release/abc", dest, 10)
        with open(dest, "rb") as f:
            return f.read()

    def test_a_download_writes_no_more_than_the_signed_size_and_stops_at_its_deadline(self):
        import updater

        self.assertEqual(self.download([b"12345", b"67890"], lambda: 0), b"1234567890")
        with self.assertRaisesRegex(updater.Refused, "larger than the one signed"):
            self.download([b"12345", b"678901"], lambda: 0)
        # A trickle: a byte a read, the clock past the deadline by the third.
        times = iter([0, 1, supervisor.DOWNLOAD_DEADLINE_S, supervisor.DOWNLOAD_DEADLINE_S + 1])
        with self.assertRaisesRegex(updater.Refused, "the download took more than"):
            self.download([b"1", b"2", b"3", b"4"], lambda: next(times))

    def test_starts_with_updates_off_and_names_the_key_it_lacks(self):
        missing = os.path.join(HOME, "signforge", "no-such.pub")
        with mock.patch.object(supervisor, "RELEASE_KEY_FILE", missing), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertIsNone(supervisor.load_updater())
        self.assertEqual(out.getvalue(), f"player updates off: no {missing}\n")

    def test_starts_with_updates_off_when_the_key_or_its_state_is_bad(self):
        key = os.path.join(HOME, "bad.pub")
        with open(key, "w") as f:
            f.write("not a key")
        with mock.patch.object(supervisor, "RELEASE_KEY_FILE", key), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertIsNone(supervisor.load_updater())
        self.assertIn("player updates off", out.getvalue())

    def watchdog(self):
        """The watchdog's state as a supervisor starts it, for one test."""
        p = mock.patch.object(supervisor.watchdog, "state", supervisor.Idle())
        p.start()
        self.addCleanup(p.stop)

    def test_an_update_s_kiosk_restart_gives_the_new_player_a_start_s_grace(self):
        self.watchdog()
        with (
            mock.patch.object(supervisor, "run", return_value=(0, "")) as run,
            mock.patch.object(supervisor.time, "monotonic", return_value=100.0),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            supervisor.kiosk_restart()
            # Its start is not a hang; a start that hangs is.
            supervisor.check_player(100.0 + supervisor.START_GRACE_S)
            self.assertEqual(run.call_count, 1)
            supervisor.check_player(100.0 + supervisor.START_GRACE_S + 1)
        self.assertEqual(run.call_count, 2)

    def test_an_update_s_kiosk_restart_during_a_retry_still_gives_the_new_player_its_grace(self):
        # #668: a watchdog restart fails at 31, so one is due again at 61; an update restarts the kiosk at 40.
        self.watchdog()
        answers = [(0, ""), (1, "Failed to restart: busy"), (0, ""), (0, "")]
        start = 31.0 - supervisor.START_GRACE_S - 1
        clock = {"now": start}
        restarted = []

        def run(*cmd, timeout=10):
            restarted.append(clock["now"])
            return answers.pop(0)

        with (
            mock.patch.object(supervisor, "run", run),
            mock.patch.object(supervisor.time, "monotonic", lambda: clock["now"]),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            supervisor.kiosk_restart()
            for clock["now"] in (31.0, 40.0, 61.0, 40.0 + supervisor.START_GRACE_S, 41.0 + supervisor.START_GRACE_S):
                if clock["now"] == 40.0:
                    supervisor.kiosk_restart()
                else:
                    supervisor.check_player(clock["now"])
        # The retry due at 61 is gone: the new player is restarted only once its own grace has passed.
        self.assertEqual(restarted, [start, 31.0, 40.0, 41.0 + supervisor.START_GRACE_S])

    def test_the_gate_is_checked_on_every_watch_beside_restarts_of_a_new_player_that_hangs(self):
        import updater

        self.watchdog()
        switched = 1000.0
        clock = {"now": switched}
        restarted = []

        def run(*cmd, timeout=10, env=None):
            restarted.append(clock["now"])
            return 0, ""

        class Gate:
            """The update's gate: it rolls the release back once its window for a first beat has passed, as updater does."""

            checks, rolled = [], False

            def check_gate(self):
                Gate.checks.append(clock["now"])
                if not Gate.rolled and clock["now"] - switched > updater.GATE_FIRST_S:
                    Gate.rolled = True
                    supervisor.kiosk_restart()

        def sleep(_):
            clock["now"] += 5
            if clock["now"] > switched + 600:
                raise Stop()

        with (
            mock.patch.object(supervisor, "run", run),
            mock.patch.object(supervisor, "updates", Gate()),
            mock.patch.object(supervisor.time, "sleep", sleep),
            mock.patch.object(supervisor.time, "monotonic", lambda: clock["now"]),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            # The switch to a new release, whose player hangs as it starts, and so does the one rolled back to.
            supervisor.kiosk_restart()
            with self.assertRaises(Stop):
                supervisor.watch_player()
        grace = supervisor.START_GRACE_S
        # The switch; the watchdog's restarts, each a grace after the last; the gate's rollback, at its own time and
        # with its own grace; then QUIET_RESTARTS in a row with no beat, and no more.
        self.assertEqual(restarted, [switched, switched + grace + 5, switched + 2 * grace + 10, switched + 305, switched + 305 + grace + 5])
        self.assertEqual(Gate.checks, [switched + 5 * i for i in range(1, 121)])

    def test_the_gate_check_waits_for_no_poll_holding_the_lock(self):
        class Gate:
            checks = 0

            def check_gate(self):
                Gate.checks += 1

        gate = Gate()
        sleeps = iter([None, Stop()])

        def sleep(_):
            nxt = next(sleeps)
            if nxt:
                raise nxt

        with mock.patch.object(supervisor, "updates", gate), mock.patch.object(supervisor.time, "sleep", sleep), mock.patch.object(supervisor, "check_player"):
            with supervisor.update_lock, self.assertRaises(Stop):
                supervisor.watch_player()
        self.assertEqual(Gate.checks, 0)


if __name__ == "__main__":
    unittest.main()

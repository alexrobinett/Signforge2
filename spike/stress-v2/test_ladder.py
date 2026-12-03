"""ladder.py's score and decoder reading: python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'"""
import unittest
from ladder import decoders, score_text, step_text

STEPS = [1, 2, 4, 8]


def run(results, score, **kw):
    return {"track": "photo", "state": "done", "steps": STEPS, "score": score, "results": [{"step": s, "pass": p} for s, p in results], **kw}


class Score(unittest.TestCase):
    def test_the_last_step_held_before_a_miss(self):
        self.assertEqual(score_text(run([(1, True), (2, True), (4, False)], 2)), "2")

    def test_holding_the_top_step_says_at_least(self):
        self.assertEqual(score_text(run([(1, True), (2, True), (4, True), (8, True)], 8)), "≥8")

    def test_nothing_held(self):
        self.assertEqual(score_text(run([(1, False)], None)), "0")

    def test_hdr_counts_the_steps_held(self):
        r = {"track": "hdr", "state": "done", "score": None, "results": [{"pass": True}, {"pass": False}]}
        self.assertEqual(score_text(r), "1/2 held")

    def test_unsupported_and_error(self):
        self.assertEqual(score_text({"track": "html", "state": "unsupported"}), "unsupported")
        self.assertEqual(score_text({"track": "html", "state": "error"}), "error")


    def test_a_step_throttled_to_its_videos_rate_says_so(self):
        r = {"track": "video", "state": "done", "steps": STEPS, "score": 4,
             "results": [{"step": 1, "pass": True}, {"step": 2, "pass": True, "throttled": {"fps": 30, "displayDroppedPct": 50}},
                         {"step": 4, "pass": True, "throttled": {"fps": 30, "displayDroppedPct": 50}}, {"step": 8, "pass": False}]}
        self.assertEqual(score_text(r), "4 (throttled to 30 fps from 2)")
        self.assertEqual(step_text(r["results"][1]), "throttled: the page ran at 30 fps (50% dropped at the display's rate), every decoded frame delivered")
        self.assertEqual(step_text(r["results"][0]), "pass")
        self.assertEqual(step_text({"pass": False, "reasons": ["50% dropped", "a frame of 67 ms"]}), "FAIL: 50% dropped; a frame of 67 ms")


def ev(pid, **props):
    return {"method": "Media.playerPropertiesChanged", "params": {"playerId": pid, "properties": [{"name": k, "value": v} for k, v in props.items()]}}


def created(*pids):
    return {"method": "Media.playersCreated", "params": {"players": list(pids)}}


class Decoders(unittest.TestCase):
    def test_names_each_players_decoder(self):
        events = [created("a", "b"), ev("a", kFrameUrl="x"), ev("a", kVideoDecoderName="VaapiVideoDecoder", kIsPlatformVideoDecoder="true"),
                  ev("a", kVideoTracks='[{"codec":"hevc","profile":"hevc main 10"}]'),
                  ev("b", kVideoDecoderName="Dav1dVideoDecoder", kIsPlatformVideoDecoder="false"), {"method": "Page.loadEventFired", "params": {}}]
        self.assertEqual(decoders(events), [{"decoder": "VaapiVideoDecoder", "platform": True, "codec": "hevc"},
                                            {"decoder": "Dav1dVideoDecoder", "platform": False}])

    def test_a_late_event_from_the_last_tracks_player_is_not_this_tracks(self):
        # The video track's player reports its decoder while the photo track loads; the photo track creates no player.
        events = [ev("old", kVideoDecoderName="VaapiVideoDecoder", kIsPlatformVideoDecoder="true"), {"method": "Page.loadEventFired", "params": {}}]
        self.assertEqual(decoders(events), [])


if __name__ == "__main__":
    unittest.main()

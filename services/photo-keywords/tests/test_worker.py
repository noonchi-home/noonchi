import base64
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))


def blank_jpeg():
    from PIL import Image

    output = io.BytesIO()
    Image.new("RGB", (32, 24)).save(output, format="JPEG")
    return base64.b64encode(output.getvalue()).decode()


class RecordedRows:
    def new_session(self):
        pass

    def __call__(self, frame, t, num):
        height, width = frame.shape[:2]
        return {
            "t": t, "frame": num, "w": width, "h": height,
            "yolo": [{"cls": "person", "conf": 0.9, "box": [2, 2, 12, 20]}] if t < 1.99 else [],
            "yolo_low": [], "kpts": None, "gaze": None,
        }


class WorkerTest(unittest.TestCase):
    def test_json_lines_reject_bad_frame_without_stopping_worker(self):
        requests = ["not JSON", json.dumps({"at_ms": 500, "session": "one", "jpeg_base64": "!"})]
        process = subprocess.run(
            [sys.executable, str(HERE / "worker.py")],
            input="\n".join(requests) + "\n", capture_output=True, text=True, encoding="utf-8", timeout=10,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        replies = list(map(json.loads, process.stdout.splitlines()))
        self.assertEqual([(r["at_ms"], r["text"]) for r in replies], [(None, None), (500, None)])
        self.assertTrue(all(r.get("error") for r in replies))

    def test_a_late_photo_never_confirms_a_line_at_an_earlier_epoch(self):
        from worker import PhotoWorker

        worker = PhotoWorker(RecordedRows())
        jpeg = blank_jpeg()

        def photo(at_ms):
            return worker.process({"at_ms": at_ms, "session": "one", "jpeg_base64": jpeg})

        self.assertIsNone(photo(0)["text"])
        self.assertIsNone(photo(1990)["text"])
        late = photo(2190)
        self.assertEqual(late["at_ms"], 2190)
        self.assertEqual(late["judgment_ms"], 2000)
        self.assertNotIn("not_visible", late["text"])
        self.assertIsNone(photo(2390)["text"])
        self.assertIn("00:00:01 start {person}{not_visible}", photo(4000)["text"])

    def test_time_zone_and_scene_context_use_the_capture_clock(self):
        from worker import PhotoWorker

        worker = PhotoWorker(RecordedRows())
        base = 1_767_225_599_000  # 2025-12-31 23:59:59 UTC
        jpeg = blank_jpeg()
        for at_ms, tv_on in ((0, False), (200, True), (2000, True)):
            result = worker.process({
                "at_ms": at_ms, "epoch_ms": base + at_ms, "offset_minutes": 540,
                "session": "one", "jpeg_base64": jpeg, "room": "living", "tv_on": tv_on,
            })
        self.assertIn("08:59:59 start {person}{living_room}", result["text"])
        self.assertIn("08:59:59 end {tv_living}{turned_off}{living_room}", result["text"])
        self.assertIn("[ongoing] {tv_living}{turned_on}{living_room} since 08:59:59 (2s)", result["text"])

    def test_room_and_tv_transitions_keep_their_source_time(self):
        from worker import PhotoWorker

        worker = PhotoWorker(RecordedRows())
        request = {"session": "one", "jpeg_base64": blank_jpeg()}
        worker.process({**request, "at_ms": 0, "room": None, "tv_on": False})
        worker.process({**request, "at_ms": 1600, "room": "living", "room_at_ms": 1500,
                        "tv_on": True, "tv_at_ms": 1400})
        text = worker.process({**request, "at_ms": 2000})["text"]
        self.assertIn("[ongoing] {person}{living_room} since 00:00:01 (1s)", text)
        self.assertIn("[ongoing] {tv_living}{turned_on}{living_room} since 00:00:01 (1s)", text)

    def test_a_failed_first_photo_can_retry_in_the_same_session(self):
        from worker import PhotoWorker

        class RetryRows(RecordedRows):
            fail = True

            def __call__(self, frame, t, num):
                if self.fail:
                    self.fail = False
                    raise RuntimeError("model busy")
                return super().__call__(frame, t, num)

        worker = PhotoWorker(RetryRows())
        request = {"session": "one", "at_ms": 0, "jpeg_base64": blank_jpeg()}
        with self.assertRaisesRegex(RuntimeError, "model busy"):
            worker.process(request)
        self.assertEqual(worker.process(request), {"at_ms": 0, "text": None})

    def test_session_switch_and_rewind_discard_the_previous_timeline(self):
        from worker import PhotoWorker

        worker = PhotoWorker(RecordedRows())
        jpeg = blank_jpeg()

        def photo(at_ms, session, **scene):
            return worker.process({"at_ms": at_ms, "session": session, "jpeg_base64": jpeg, **scene})

        photo(0, "one", room="kitchen")
        self.assertIn("{person}{kitchen}", photo(2000, "one")["text"])
        photo(0, "two", room="living")
        new = photo(2000, "two")["text"]
        self.assertIn("{person}{living_room}", new)
        self.assertNotIn("kitchen", new)
        self.assertIsNone(photo(0, "two")["text"])
        self.assertNotIn("living_room", photo(2000, "two")["text"])

    def test_saved_rows_use_the_same_debounce_and_keep_confirmation_time(self):
        row = {"w": 32, "h": 24, "kpts": None, "yolo": [], "yolo_low": [], "gaze": None}
        requests = [
            {"at_ms": t, "session": "recording", "raw": row} for t in (0, 200, 2000)
        ]
        requests.append({"at_ms": 2200, "session": "recording", "finish": True})
        process = subprocess.run(
            [sys.executable, str(HERE / "worker.py"), "--replay-raw"],
            input="\n".join(map(json.dumps, requests)) + "\n",
            capture_output=True, text=True, encoding="utf-8", timeout=10,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        first, confirmed, judgment, finish = map(json.loads, process.stdout.splitlines())
        self.assertEqual(first["events"], [])
        self.assertEqual(confirmed["events"], [
            {"atom": "{person}{not_visible}", "kind": "start", "t": 0.0, "known": 0.2},
        ])
        self.assertEqual(judgment["text"],
                         "00:00:00 start {person}{not_visible}\n[ongoing] {person}{not_visible} since 00:00:00 (2s)")
        self.assertEqual(finish, {"at_ms": 2200, "text": None, "events": []})

    def test_supplied_depth_is_scaled_along_the_camera_ray(self):
        import numpy as np

        from geometry import FrameDepth, FrameWorld

        world = FrameWorld()
        world.set(0.2, {
            "center": [0, 0, 1.5],
            "axes": [[2, 0, 0], [0, 0, 2], [0, -2, 0]],
            "intrinsic": [[25, 0, 8], [0, 25, 6], [0, 0, 1]],
            "size": [16, 12],
        }, 32, 24)
        depth = FrameDepth()
        depth.set(np.full((4, 4), 1.5), world.at(0.2))
        np.testing.assert_allclose(depth.patch(0.2, [(16, 12)]), [0, 3, 1.5])

    def test_recording_geometry_uses_the_media_offset_after_seek(self):
        import numpy as np

        from geometry import recorded_geometry

        with tempfile.TemporaryDirectory() as base:
            root = Path(base)
            clip = root / "scene"
            clip.mkdir()
            (clip / "camera_path.json").write_text(
                json.dumps({"report": {"맞은 짝": [{"어긋남 m": 0.2}]}}, ensure_ascii=False), encoding="utf-8",
            )
            np.savez(clip / "twin_pose.npz", t=[0.0, 1.0], center=[[0, 0, 1], [1, 0, 1]],
                     axes=[np.eye(3), np.eye(3)], intrinsic=[np.eye(3), np.eye(3)], size=[32, 24])
            np.savez(clip / "depth.npz", t=[0.0, 1.0], depth=np.array([[[1.0]], [[2.0]]]))
            world, depth = recorded_geometry(root, "scene.mp4", 32, 24, 1)
            np.testing.assert_allclose(world.at(0).c, [1, 0, 1])
            self.assertEqual(depth.at_pixel(0, 0, 0), 2.0)

    def test_long_live_history_retains_ongoing_lines_and_sink_release(self):
        from stream import JudgeTimeline, event

        timeline = JudgeTimeline({"sink_counter": "kitchen"})
        timeline.step(0, [], {"room": "kitchen", "tv_on": False})
        holding = "{person}{holding}{cup_1}"
        placed = "{cup_1}{placed_on}{sink_counter}"
        timeline.step(3, [event(3, "start", holding, 3)], {})
        timeline.step(4, [event(4, "end", holding, 4)], {})
        for t in range(6, 120, 2):
            away = "{person}{standing_at}"
            timeline.step(t, [event(t - 1, "start", away, t), event(t, "end", away, t)], {})
            timeline.text(t, 0)

        timeline.step(120, [event(120, "start", placed, 120)], {})
        self.assertIn("00:02:00 start {cup_1}{inside}{sink}", timeline.text(120, 0))
        timeline.step(180, [], {})
        text = timeline.text(180, 0)
        self.assertIn("[ongoing] {cup_1}{inside}{sink} since 00:02:00 (60s)", text)
        self.assertIn("[ongoing] {person}{kitchen} since 00:00:00 (180s)", text)
        self.assertIn("[ongoing] {tv_living}{turned_off}{living_room} since 00:00:00 (180s)", text)
        timeline.step(200, [], {})
        self.assertIn("[ongoing] {cup_1}{inside}{sink} since 00:02:00 (80s)", timeline.text(200, 0))
        self.assertLess(len(timeline.events), 20)

    def test_height_spans_match_the_batch_rule_with_causal_end_confirmation(self):
        from motion import height_lines
        from stream import HeightWindow

        pts = [(i / 5, 1.2 if 3 <= i < 11 else 1.0) for i in range(19)]
        batch = height_lines({"cup_1": pts}, step=0.2, detect=True)
        window = HeightWindow()
        observed = [e for t, z in pts for e in window.step(t, {"cup_1": z})]

        self.assertEqual([(e["t"], e["kind"], e["atom"]) for e in observed], [
            point for start, end, a, _, _ in batch for point in ((start, "start", a), (end, "end", a))
        ])
        self.assertEqual([e["known"] for e in observed], [0.6, 1.8, 2.2, 3.4])
        self.assertEqual([e["known"] for e in observed if e["kind"] == "start"],
                         [first for _, _, _, first, _ in batch])

    def test_a_motion_window_can_merge_after_a_missed_photo_and_finish_at_eof(self):
        from stream import HeightWindow

        window = HeightWindow()
        pts = [(0.0, 1.0), (0.2, 1.0), (0.4, 1.0), (0.6, 1.2), (0.8, 1.2), (1.0, None), (1.2, 1.4)]
        observed = [e for t, z in pts for e in window.step(t, {} if z is None else {"cup_1": z})]
        self.assertEqual(observed, [
            {"atom": "{cup_1}{moving_up}", "t": 0.4, "kind": "start", "known": 0.6},
        ])
        self.assertEqual(window.finish(1.4), [
            {"atom": "{cup_1}{moving_up}", "t": 1.2, "kind": "end", "known": 1.4},
        ])
        self.assertEqual(window.finish(1.4), [])

    def test_merged_height_windows_retain_extrema_between_comparisons(self):
        from stream import HeightWindow

        window = HeightWindow()
        for t, z in [(0.0, 1.0), (0.2, 1.29), (0.4, 1.0), (0.6, 1.2), (0.8, 1.3), (1.0, 1.25)]:
            window.step(t, {"cup_1": z})
        self.assertIn({"atom": "{cup_1}{moving_up}", "t": 0.8, "kind": "end", "known": 1.2}, window.finish(1.2))


if __name__ == "__main__":
    unittest.main()

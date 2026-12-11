import argparse
import base64
import binascii
import contextlib
import json
import os
import sys
from pathlib import Path

EPOCH_MS = 2000


def env(name, default):
    return os.getenv(name, "").strip() or default


def model_path(name, default):
    value = env(name, "")
    if not value or "://" in value:
        return value or default
    return str(Path(value).expanduser().resolve())


class Vision:
    def __init__(self):
        self.rtmw = None
        cache_home = Path(env("XDG_CACHE_HOME", Path.home() / ".cache"))
        self.cache = Path(env("PHOTO_KEYWORDS_MODEL_DIR", cache_home / "noonchi/photo-keywords")).expanduser().resolve()

    @contextlib.contextmanager
    def model_directory(self):
        self.cache.mkdir(parents=True, exist_ok=True)
        for key, folder in (("TORCH_HOME", "torch"), ("YOLO_CONFIG_DIR", "ultralytics")):
            os.environ[key] = str(Path(env(key, self.cache / folder)).expanduser().resolve())
        cwd = Path.cwd()
        os.chdir(self.cache)
        try:
            yield
        finally:
            os.chdir(cwd)

    def new_session(self):
        from run_models import RTMW_URL, YOLO_W

        yolo_weights = model_path("PHOTO_KEYWORDS_YOLO_WEIGHTS", YOLO_W)
        rtmw_model = model_path("PHOTO_KEYWORDS_RTMW_MODEL", RTMW_URL)
        gaze_repo = env("PHOTO_KEYWORDS_GAZE_REPO", "fkryan/gazelle")
        source = "local" if Path(gaze_repo).expanduser().is_dir() else "github"
        if source == "local":
            gaze_repo = str(Path(gaze_repo).expanduser().resolve())
        with self.model_directory():
            self.load(yolo_weights, rtmw_model, gaze_repo, source)

    def load(self, yolo_weights, rtmw_model, gaze_repo, source):
        from ultralytics import YOLOE

        from common import CLASSES
        from run_models import GAZE, RTMW_SIZE, YOLO_WORDS

        if self.rtmw is None:
            import onnxruntime as ort
            import torch
            from rtmlib import RTMPose

            device = env("PHOTO_KEYWORDS_DEVICE", "cuda")
            if device.startswith("cuda") and not torch.cuda.is_available():
                raise RuntimeError("PHOTO_KEYWORDS_DEVICE requires a CUDA-enabled PyTorch installation")
            if device.startswith("cuda"):
                if hasattr(ort, "preload_dlls"):
                    ort.preload_dlls()
                if "CUDAExecutionProvider" not in ort.get_available_providers():
                    raise RuntimeError("RTMW on CUDA requires onnxruntime-gpu")
            rtmw = RTMPose(
                onnx_model=rtmw_model,
                model_input_size=RTMW_SIZE, backend="onnxruntime", device=device,
            )
            if device.startswith("cuda") and "CUDAExecutionProvider" not in rtmw.session.get_providers():
                raise RuntimeError("RTMW could not initialize ONNX Runtime CUDAExecutionProvider")
            gaze, transform = torch.hub.load(gaze_repo, GAZE, source=source, trust_repo=True)
            self.gaze, self.transform = gaze.to(device).eval(), transform
            self.device, self.torch, self.rtmw = device, torch, rtmw
        self.yolo = YOLOE(yolo_weights)
        self.yolo.set_classes(YOLO_WORDS)
        self.ids = [key for key, name in self.yolo.names.items() if name in CLASSES]

    def __call__(self, frame, t, num):
        from run_models import photo_row

        def synchronize():
            if self.device.startswith("cuda"):
                self.torch.cuda.synchronize(self.device)

        with self.model_directory():
            row, _, _ = photo_row(
                frame, t, num, self.yolo, self.ids, self.rtmw, self.gaze, self.transform, self.device,
                "tracktrack.yaml", True, sync=synchronize, no_grad=self.torch.no_grad,
            )
        return row


def number(value):
    return type(value) in (int, float) and abs(value) <= 2**53 - 1


def read_jpeg(encoded):
    if not isinstance(encoded, str):
        raise ValueError("jpeg_base64 is required")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("invalid jpeg_base64") from exc
    if not data.startswith(b"\xff\xd8\xff"):
        raise ValueError("a JPEG photo is required")
    import cv2
    import numpy as np

    frame = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise ValueError("JPEG decoding failed")
    return frame


def read_geometry(request):
    import numpy as np

    camera, depth = request.get("camera"), request.get("depth")
    if camera is not None:
        if not isinstance(camera, dict):
            raise ValueError("camera must be an object")
        for key, shape in (("center", (3,)), ("axes", (3, 3)), ("intrinsic", (3, 3))):
            arr = np.asarray(camera.get(key), dtype=float)
            if arr.shape != shape or not np.isfinite(arr).all():
                raise ValueError(f"invalid camera.{key}")
            if arr.ndim == 2 and np.linalg.matrix_rank(arr) != 3:
                raise ValueError(f"camera.{key} must be invertible")
        if "size" in camera:
            size = camera["size"]
            if not isinstance(size, list) or len(size) != 2 or not all(number(n) and n > 0 for n in size):
                raise ValueError("camera.size must be [width, height]")
        if "margin" in camera and not (number(camera["margin"]) and camera["margin"] >= 0):
            raise ValueError("camera.margin must be nonnegative")
    if depth is not None:
        if camera is None:
            raise ValueError("depth requires camera")
        depth = np.asarray(depth, dtype=float)
        if depth.ndim != 2 or not depth.size:
            raise ValueError("depth must be a nonempty depth map")
    return camera, depth


class PhotoWorker:
    def __init__(self, vision=None, *, replay_raw=False, geometry_dir=None):
        self.vision = Vision() if vision is None else vision
        self.replay_raw = replay_raw
        self.geometry_dir = Path(geometry_dir) if geometry_dir else None
        self.session, self.last_at_ms = None, None

    def process(self, request):
        if not isinstance(request, dict):
            raise ValueError("request must be a JSON object")
        at_ms, session = request.get("at_ms"), request.get("session")
        if not number(at_ms) or at_ms < 0:
            raise ValueError("at_ms must be a nonnegative number")
        if not isinstance(session, str) or not session:
            raise ValueError("session is required")
        epoch_ms, offset_minutes = request.get("epoch_ms", at_ms), request.get("offset_minutes", 0)
        if not number(epoch_ms) or not number(offset_minutes) or abs(offset_minutes) >= 24 * 60:
            raise ValueError("invalid epoch_ms or offset_minutes")
        clip, room, tv_on = request.get("clip"), request.get("room"), request.get("tv_on")
        if clip is not None and not isinstance(clip, str):
            raise ValueError("clip must be a string")
        if room is not None and (not isinstance(room, str) or not room.replace("_", "").isalnum()):
            raise ValueError("room must be a room identifier or null")
        if tv_on is not None and type(tv_on) is not bool:
            raise ValueError("tv_on must be a boolean or null")
        for field in ("room_at_ms", "tv_at_ms"):
            if field in request and not (number(request[field]) and 0 <= request[field] <= at_ms):
                raise ValueError(f"{field} must be at or before at_ms")

        response = {"at_ms": at_ms, "text": None}
        reset = session != self.session or self.last_at_ms is None or at_ms < self.last_at_ms
        if self.replay_raw and request.get("finish") is True:
            if reset:
                raise ValueError("finish must follow the final photo in the same session")
            t = (at_ms - self.first_at_ms) / 1000
            response["events"] = self.pipeline.height.finish(t)
            self.last_at_ms = at_ms
            return response
        if not reset and at_ms == self.last_at_ms:
            return response
        if self.replay_raw:
            row = request.get("raw")
            if not isinstance(row, dict) or not all(key in row for key in ("w", "h", "yolo", "kpts")):
                raise ValueError("raw mode requires a pilot photo row")
            w, h = row["w"], row["h"]
            if type(w) is not int or type(h) is not int or min(w, h) < 1:
                raise ValueError("raw photo dimensions must be positive integers")
        else:
            frame = read_jpeg(request.get("jpeg_base64"))
            h, w = frame.shape[:2]
        camera, depth = read_geometry(request)

        if reset:
            self.begin(at_ms, session, epoch_ms, clip, w, h, camera)

        t = (at_ms - self.first_at_ms) / 1000
        origin = self.origin_s + offset_minutes * 60
        due = self.next_ms
        if at_ms >= due:
            due += int((at_ms - due) // EPOCH_MS) * EPOCH_MS
        if at_ms > due:
            response["text"] = self.timeline.text((due - self.first_at_ms) / 1000, origin)
        if not self.replay_raw:
            row = self.vision(frame, t, self.frame_num)
        if self.frame_world is not None:
            self.frame_world.set(t, camera, w, h)
            self.frame_depth.set(depth, self.frame_world.at(t))
        events = self.pipeline.step({**row, "t": t})
        if self.frame_world is not None:
            self.frame_world.keep(self.pipeline.mem.objs)

        scene = {key: request[key] for key in ("room", "tv_on") if key in request}
        for prefix in ("room", "tv"):
            stamp = request.get(f"{prefix}_at_ms", at_ms)
            scene[f"{prefix}_at_s"] = max(0.0, (stamp - self.first_at_ms) / 1000)
        self.timeline.step(t, events, scene, self.pipeline.settled_before(t))
        if at_ms >= due:
            if at_ms == due:
                response["text"] = self.timeline.text(t, origin)
            response["judgment_ms"] = due
            self.next_ms = due + EPOCH_MS
        if self.replay_raw:
            response["events"] = events
        self.last_at_ms = at_ms
        self.frame_num += 1
        return response

    def begin(self, at_ms, session, epoch_ms, clip, w, h, camera):
        from geometry import FrameDepth, FrameWorld, recorded_geometry
        from judge_text import furniture_rooms
        from stream import JudgeTimeline, PhotoPipeline

        geometry = recorded_geometry(self.geometry_dir, clip, w, h, at_ms / 1000)
        self.frame_world = self.frame_depth = None
        if geometry is None:
            self.frame_world, self.frame_depth = FrameWorld(), FrameDepth()
            self.frame_world.set(0, camera, w, h)
            geometry = self.frame_world, self.frame_depth
        self.pipeline = PhotoPipeline(*geometry)
        self.timeline = JudgeTimeline(furniture_rooms())
        if not self.replay_raw:
            self.vision.new_session()
        self.session, self.first_at_ms, self.last_at_ms = session, at_ms, None
        self.origin_s = epoch_ms / 1000
        self.next_ms = at_ms + EPOCH_MS
        self.frame_num = 0


def main():
    parser = argparse.ArgumentParser(description="Read photo keyword requests and write one JSON response per line")
    parser.add_argument("--replay-raw", action="store_true", help="Read saved pilot rows in raw instead of running vision on JPEGs")
    parser.add_argument("--prepare-models", action="store_true", help="Load the models and populate the local cache, then exit")
    args = parser.parse_args()
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    if args.prepare_models:
        import numpy as np

        with contextlib.redirect_stdout(sys.stderr):
            vision = Vision()
            vision.new_session()
            vision(np.zeros((640, 640, 3), dtype=np.uint8), 0.0, 0)
        return
    worker = PhotoWorker(replay_raw=args.replay_raw, geometry_dir=env("PHOTO_KEYWORDS_GEOMETRY_DIR", None))
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            with contextlib.redirect_stdout(sys.stderr):
                response = worker.process(request)
        except Exception as exc:
            at = request.get("at_ms") if isinstance(request, dict) else None
            print(f"photo keywords: {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
            response = {"at_ms": at if number(at) else None, "text": None, "error": str(exc)}
        print(json.dumps(response, ensure_ascii=False, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()

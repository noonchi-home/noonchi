"""사전 시험 공통: 설정 숫자, 물건 목록, 사진 뽑기, 정답 읽기, 한글 글꼴."""
import base64
import json
import os
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
RUNTIME = (HERE.parents[3] if len(HERE.parents) > 3 else HERE) / "runtime"  # 공유 안 함 폴더 (서버처럼 얕은 폴더면 이 폴더 안)
VIDEOS = RUNTIME / "pilot-videos"
OUT = RUNTIME / "pilot-out"

# 우리 목록 25종류 + 사람 (decisions.md 2026-12-04, COCO 이름)
OBJECTS = ["cup", "bottle", "bowl", "ramen", "spoon", "fork", "knife", "remote", "cell phone", "laptop", "book",
           "umbrella", "handbag", "mouse", "keyboard"]
FURNITURE = ["chair", "couch", "bed", "dining table", "sink", "toilet", "tv", "refrigerator", "microwave",
             "oven", "potted plant"]
CLASSES = ["person"] + OBJECTS + FURNITURE
DRINK = {"cup", "bottle"}  # 마시는 그릇: 머그컵·물병·캔은 YOLO가 cup 또는 bottle로 본다

# 채점 설정 (결정 전, 결과를 보고 바꿀 수 있다)
KPT_THR = 2.5          # RTMW 점을 «보임»으로 칠 최소 점수 (모델 원래 값: 가려진 점 1.1~2.4, 보이는 손 4.4~9. 2026-12-05 결정 2.5)
NEAR_FACE_RATIO = 0.25  # 입 가운데가 컵 윤곽에서 «얼굴 높이 × 이 값» 안이면 «입이 컵 근처»
INOUT_THR = 0.5         # Gaze-LLE 화면 안 점수가 이보다 낮으면 «시선: 밖»
PASS = {"yolo": 0.80, "rtmw": 0.70, "gaze": 0.70, "track": 2}  # 합격선 (2026-12-05 결정)

# RTMW 점 133개 번호 (COCO-WholeBody 순서)
HEAD = range(0, 5)        # 코·눈·귀
FACE = range(23, 91)      # 얼굴 68
MOUTH = range(71, 91)     # 얼굴 48~67번 = 입 둘레
LIPS = range(71, 83)      # 얼굴 48~59번 = 입술 바깥 둘레 12점
LHAND = range(91, 112)
RHAND = range(112, 133)
BODY_LINKS = [(5, 7), (7, 9), (6, 8), (8, 10), (5, 6), (5, 11), (6, 12), (11, 12), (11, 13), (13, 15),
              (12, 14), (14, 16), (0, 1), (0, 2), (1, 3), (2, 4), (15, 17), (15, 18), (15, 19), (16, 20),
              (16, 21), (16, 22)]
HAND_LINKS = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (0, 9), (9, 10), (10, 11),
              (11, 12), (0, 13), (13, 14), (14, 15), (15, 16), (0, 17), (17, 18), (18, 19), (19, 20)]


def sample_frames_n(path, interval):
    """영상에서 interval초마다 사진 한 장씩 (t초, 영상 속 장 번호, 사진)을 낸다.
    모델(run_models.py)과 VGGT(vggt_cam.py)가 이 함수 하나로 사진을 골라 같은 장을 쓴다(12-06)."""
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    nxt, i = 0.0, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        t = i / fps
        if t + 1e-6 >= nxt:
            yield round(nxt, 3), i, frame
            nxt += interval
        i += 1
    cap.release()


def sample_frames(path, interval):
    """영상에서 interval초마다 사진 한 장씩 (t초, 사진)을 낸다."""
    for t, _, frame in sample_frames_n(path, interval):
        yield t, frame


def load_answers():
    return json.loads((HERE / "answers.json").read_text(encoding="utf-8"))["videos"]


def in_spans(t, spans):
    return any(s <= t <= e for s, e in spans)


def heat_encode(h):
    return base64.b64encode((np.clip(h, 0, 1) * 255).astype(np.uint8).tobytes()).decode()


def heat_decode(s, size=64):
    return np.frombuffer(base64.b64decode(s), np.uint8).reshape(size, size).astype(np.float32) / 255


def read_raw(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line]


def font(size):
    from PIL import ImageFont
    for p in [os.environ.get("PILOT_FONT", ""), "C:/Windows/Fonts/malgun.ttf",
              "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
              "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"]:
        if p and Path(p).exists():
            return ImageFont.truetype(p, size)
    raise SystemExit("한글 글꼴이 없다: apt-get install -y fonts-nanum 또는 PILOT_FONT=글꼴경로")


def mouth_center(kpts):
    """입 둘레 점 평균 (x, y)와 얼굴 높이. 입 점이 안 보이면 None."""
    if kpts is None:
        return None
    k = np.array(kpts, np.float32)
    m = k[list(MOUTH)]
    m = m[m[:, 2] >= KPT_THR]
    f = k[list(FACE)]
    f = f[f[:, 2] >= KPT_THR]
    if len(m) < 5 or len(f) < 10:
        return None
    return float(m[:, 0].mean()), float(m[:, 1].mean()), float(f[:, 1].max() - f[:, 1].min())


def lips(kpts):
    """입술 바깥 점 중 보이는 것 [(x, y), ...]."""
    if kpts is None:
        return []
    k = np.array(kpts, np.float32)[list(LIPS)]
    return [(float(x), float(y)) for x, y, c in k if c >= KPT_THR]


def poly_dist(poly, x, y):
    """윤곽 안이면 0 이상, 밖이면 음수(윤곽까지 거리, 픽셀)."""
    if not poly or len(poly) < 3:
        return -1e9
    return cv2.pointPolygonTest(np.array(poly, np.float32), (x, y), True)


def mouth_near_drink(row):
    mc = mouth_center(row.get("kpts"))
    if mc is None:
        return False
    x, y, fh = mc
    return any(poly_dist(d["poly"], x, y) >= -NEAR_FACE_RATIO * fh for d in row["yolo"] if d["cls"] in DRINK)


def gaze_on(row, cls):
    g = row.get("gaze")
    if not g or g["inout"] < INOUT_THR:
        return False
    return any(poly_dist(d["poly"], g["x"], g["y"]) >= 0 for d in row["yolo"] if d["cls"] == cls)


def seen(row, classes):
    return any(d["cls"] in classes for d in row["yolo"])

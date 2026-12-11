"""GPU 서버에서 돌린다: 영상마다 interval초 간격 사진에 YOLOE-26-l-seg(낱말 목록 YOLO_WORDS)+TrackTrack, RTMW, Gaze-LLE를 돌려
사진마다 한 줄씩 raw/<영상>.jsonl에 저장하고, 시간·GPU 메모리를 run.json에 남긴다.
겹쳐 그린 영상 overlay/<영상>.mp4: YOLO·RTMW는 자기 그리기 함수(결과.plot(), rtmlib draw_skeleton)로 그린다.
시선은 Gaze-LLE 열 지도에서 진한 곳(HEAT_SHOW 이상)만 색칠하고 눈→시선 점 화살표를 더한다
(Gaze-LLE 자기 함수는 화면 전체를 파랗게 덮어서 쓰지 않는다, 2026-12-05 결정 1번).

    python run_models.py   (기본: 영상 runtime/pilot-videos, 결과 runtime/pilot-out)
"""
import argparse
import json
import subprocess
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from common import OUT, VIDEOS, CLASSES, FACE, HEAD, INOUT_THR, KPT_THR, heat_encode, sample_frames_n

HEAT_SHOW = 0.3  # 시선 열 지도에서 이 값 이상인 곳만 색칠
YOLO_CONF = 0.25  # YOLO 확신 기준 = 라이브러리 기본값 (12-05 0.1 → 12-07 3회차 YOLOE로 바꾸며 0.25)
MASK_ALPHA = 0.2  # YOLO 윤곽 칠하기 투명도 (YOLO 기본 0.5는 사람이 진한 파랑으로 덮임, 2026-12-05 결정 A)

YOLO_W = "yoloe-26l-seg.pt"  # 12-07 결정: YOLOE로 다시 시작
YOLO_WORDS = ["person", "cup", "bowl", "remote", "laptop", "book", "bottle",   # 12-07 결정(가방 뺌)
              "chair", "couch", "dining table", "sink", "tv", "refrigerator",
              "ramen"]   # 12-07 결정(먹기용 음식 낱말 하나)
RTMW_URL = ("https://download.openmmlab.com/mmpose/v1/projects/rtmw/onnx_sdk/"
            "rtmw-dw-x-l_simcc-cocktail14_270e-384x288_20231122.zip")
RTMW_SIZE = (288, 384)  # (너비, 높이)
GAZE = "gazelle_dinov2_vitb14_inout"


def gpu_mem_mb():
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=10).stdout
        return int(out.split()[0])
    except Exception:
        return None


def sync():
    import torch
    if torch.cuda.is_available():
        torch.cuda.synchronize()


def outline(xy):
    """YOLO 윤곽 점들을 줄여 [[x, y], ...]로. 없으면 []."""
    if xy is None or len(xy) < 3:
        return []
    p = cv2.approxPolyDP(np.asarray(xy, np.float32).reshape(-1, 1, 2), 1.5, True)
    return p.reshape(-1, 2).round().astype(int).tolist()


def head_box(kpts, w, h):
    """RTMW 얼굴 점(없으면 코·눈·귀)으로 머리 상자를 만든다. 정규화 (x1,y1,x2,y2) 또는 None."""
    k = np.array(kpts, np.float32)
    pts = k[list(FACE)]
    pts = pts[pts[:, 2] >= KPT_THR]
    src = "face"
    if len(pts) < 10:
        pts = k[list(HEAD)]
        pts = pts[pts[:, 2] >= KPT_THR]
        src = "head"
    if len(pts) < 2:
        return None, "none"
    cx, cy = pts[:, 0].mean(), pts[:, 1].mean()
    side = max(np.ptp(pts[:, 0]), np.ptp(pts[:, 1]), 0.04 * max(w, h)) * 1.4
    x1, y1 = max(0, cx - side / 2), max(0, cy - side / 2)
    x2, y2 = min(w, cx + side / 2), min(h, cy + side / 2)
    return tuple(round(float(v), 4) for v in (x1 / w, y1 / h, x2 / w, y2 / h)), src


def eyes(kpts, hb, w, h):
    """두 눈(RTMW 1·2번 점) 가운데. 눈이 안 보이면 머리 상자 가운데."""
    k = np.array(kpts, np.float32)[[1, 2]]
    k = k[k[:, 2] >= KPT_THR]
    if len(k):
        return int(k[:, 0].mean()), int(k[:, 1].mean())
    if hb:
        return int((hb[0] + hb[2]) / 2 * w), int((hb[1] + hb[3]) / 2 * h)
    return None


def photo_row(frame, t, num, yolo, ids, rtmw, gaze, gaze_tf, device, tracker, low, sync=sync, no_grad=None):
    """사진 한 장에 사진 AI를 돌려 raw 한 줄, 걸린 시간(ms), 그림용 결과를 낸다. 차례: YOLOE 추적 → (사람이 있으면) RTMW → Gaze-LLE
    → (low면) 같은 YOLOE로 약한 결과 한 번 더(추적이 버린 상자, 키워드가 씀). run_models와 속도 시험(live_speed.py)이 같이 쓴다(12-08)."""
    if no_grad is None:
        import torch
        no_grad = torch.no_grad
    h, w = frame.shape[:2]
    sync(); t0 = time.perf_counter()
    r = yolo.track(frame, persist=True, tracker=tracker, classes=ids, conf=YOLO_CONF, verbose=False, device=device)[0]
    sync(); t1 = time.perf_counter()
    dets, person = [], None
    if r.boxes is not None and len(r.boxes):
        tid = r.boxes.id.int().tolist() if r.boxes.is_track else [None] * len(r.boxes)
        polys = r.masks.xy if r.masks is not None else [None] * len(r.boxes)
        for i in range(len(r.boxes)):
            cls = yolo.names[int(r.boxes.cls[i])]
            box = [round(float(v), 1) for v in r.boxes.xyxy[i].tolist()]
            conf = round(float(r.boxes.conf[i]), 3)
            poly = outline(polys[i])
            dets.append({"id": tid[i], "cls": cls, "conf": conf, "box": box, "poly": poly})
            if cls == "person" and (person is None or conf > person["conf"]):
                person = dets[-1]
    kpts = hb = kp = sc = heat = None
    src = "none"
    g = None
    ms = {"yolo": (t1 - t0) * 1000, "rtmw": None, "gaze": None, "low": None}
    if person is not None:  # 사람은 늘 한 명: 가장 확신 높은 사람 하나만 본다
        kp, sc = rtmw(frame, bboxes=[person["box"]])
        sync(); t2 = time.perf_counter()
        kpts = [[round(float(x), 1), round(float(y), 1), round(float(s), 3)] for (x, y), s in zip(kp[0], sc[0])]
        hb, src = head_box(kpts, w, h)
        img = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        with no_grad():
            o = gaze({"images": gaze_tf(img).unsqueeze(0).to(device), "bboxes": [[hb]]})
        sync(); t3 = time.perf_counter()
        heat = o["heatmap"][0][0].float().cpu().numpy()
        yy, xx = np.unravel_index(int(heat.argmax()), heat.shape)
        g = {"x": round((xx + 0.5) / heat.shape[1] * w, 1), "y": round((yy + 0.5) / heat.shape[0] * h, 1),
             "inout": round(float(o["inout"][0][0]), 3), "heat": heat_encode(heat)}
        ms["rtmw"], ms["gaze"] = (t2 - t1) * 1000, (t3 - t2) * 1000
    weak = None
    if low:
        sync(); t4 = time.perf_counter()
        p = yolo.predict(frame, classes=ids, conf=YOLO_CONF, verbose=False, device=device)[0]
        lp = p.masks.xy if p.masks is not None else [None] * len(p.boxes)
        weak = [{"cls": yolo.names[int(c)], "conf": round(float(f), 3), "box": [round(float(v), 1) for v in b],
                 "poly": outline(m)} for c, f, b, m in zip(p.boxes.cls, p.boxes.conf, p.boxes.xyxy, lp)]
        sync(); ms["low"] = (time.perf_counter() - t4) * 1000
    row = {"t": t, "frame": num, "yolo_low": weak, "w": w, "h": h, "yolo": dets, "kpts": kpts, "head_box": hb, "head_src": src, "gaze": g}
    return row, ms, {"r": r, "kp": kp, "sc": sc, "heat": heat}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--videos", default=str(VIDEOS))
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--interval", type=float, default=0.1)
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--only", default="", help="이 영상 이름만 (예: read_193230597)")
    ap.add_argument("--low", action="store_true", help="추적과 따로 YOLO만 한 번 더 돌려 확신 YOLO_CONF 이상 결과를 yolo_low에 저장 (추적은 0.25 아래를 버려서)")
    ap.add_argument("--tracker", default="tracktrack.yaml", help="추적 설정 파일 (예: trackers/loose.yaml)")
    ap.add_argument("--overlay-width", type=int, default=1280, help="겹쳐 그린 영상의 긴 변 픽셀")
    a = ap.parse_args()
    out = Path(a.out)
    (out / "raw").mkdir(parents=True, exist_ok=True)
    (out / "overlay").mkdir(parents=True, exist_ok=True)

    import torch   # 예전처럼 onnxruntime보다 먼저(파일 맨 위에 있던 것을 시험이 토치 없이 돌도록 옮김, 12-08)
    import onnxruntime as ort
    if hasattr(ort, "preload_dlls"):  # torch가 깐 CUDA 라이브러리를 onnxruntime도 쓰게
        ort.preload_dlls()
    from rtmlib import RTMPose, draw_skeleton
    from ultralytics import YOLOE
    import ultralytics
    import inspect
    from ultralytics.utils import plotting

    _masks = plotting.Annotator.masks  # YOLO 자기 윤곽 칠하기 함수를 그대로 쓰고 투명도만 바꾼다(결과.plot()에는 투명도 설정이 없다)

    def masks_light(self, *args, **kw):
        kw["alpha"] = MASK_ALPHA
        return _masks(self, *args, **kw)
    plotting.Annotator.masks = masks_light
    print("윤곽 칠하기 함수:", inspect.signature(_masks), "투명도", MASK_ALPHA, flush=True)

    mem0 = gpu_mem_mb()
    rtmw = RTMPose(onnx_model=RTMW_URL, model_input_size=RTMW_SIZE, backend="onnxruntime", device=a.device)
    gaze, gaze_tf = torch.hub.load("fkryan/gazelle", GAZE, trust_repo=True)
    gaze = gaze.to(a.device).eval()
    providers = rtmw.session.get_providers() if hasattr(rtmw, "session") else None
    print("RTMW 실행 장치:", providers, flush=True)
    run = {"interval": a.interval, "yolo": YOLO_W, "tracker": a.tracker, "yolo_conf": YOLO_CONF, "heat_show": HEAT_SHOW, "mask_alpha": MASK_ALPHA, "rtmw": RTMW_URL,
           "gaze": GAZE, "ultralytics": ultralytics.__version__, "torch": torch.__version__,
           "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
           "gpu_mem_before_mb": mem0, "rtmw_providers": providers, "started": time.strftime("%Y-%m-%d %H:%M:%S"), "videos": {}}

    videos = sorted(Path(a.videos).glob("*.mp4"))
    if a.only:
        videos = [v for v in videos if v.stem == a.only]
    for vi, vp in enumerate(videos):
        yolo = YOLOE(YOLO_W)  # 영상마다 새로 만들어 추적 번호를 처음부터 센다
        yolo.set_classes(YOLO_WORDS)
        ids = [k for k, v in yolo.names.items() if v in CLASSES]
        warm = vi == 0
        rows, ms = [], {"yolo": [], "rtmw": [], "gaze": [], "low": []}
        vw = None
        for t, num, frame in sample_frames_n(vp, a.interval):
            h, w = frame.shape[:2]
            row, pms, x = photo_row(frame, t, num, yolo, ids, rtmw, gaze, gaze_tf, a.device, a.tracker, a.low)
            r, kp, sc, heat = x["r"], x["kp"], x["sc"], x["heat"]
            kpts, hb, g = row["kpts"], row["head_box"], row["gaze"]
            if not (warm and len(rows) < 20):  # 첫 영상 앞 20장은 예열: 시간은 버린다
                for k, v in pms.items():
                    if v is not None:
                        ms[k].append(v)
            keep = r.boxes.conf >= 0.25 if r.boxes is not None else None  # 영상에는 기본 기준(0.25) 넘는 것만 그린다
            vis = (r[keep] if keep is not None else r).plot()  # YOLO 그림: 윤곽·상자·종류·확신·추적 번호
            if kp is not None:
                vis = draw_skeleton(vis, kp, sc, kpt_thr=KPT_THR)  # RTMW 그림 (점수 KPT_THR 미만 점은 안 그림)
                hm = cv2.resize(heat, (w, h))  # Gaze-LLE 열 지도: 진한 곳만 색칠
                cm = cv2.applyColorMap((np.clip(hm, 0, 1) * 255).astype(np.uint8), cv2.COLORMAP_JET)
                vis = np.where((hm >= HEAT_SHOW)[..., None], (vis * 0.5 + cm * 0.5).astype(np.uint8), vis)
                e = eyes(kpts, hb, w, h)
                if e and g["inout"] >= INOUT_THR:  # 우리가 더한 것: 눈 → 시선 점 화살표 (시선이 화면 밖이면 안 그림)
                    cv2.arrowedLine(vis, e, (int(g["x"]), int(g["y"])), (0, 0, 255), 4, tipLength=0.05)
            s = a.overlay_width / max(w, h)
            vis = cv2.resize(vis, (int(w * s) // 2 * 2, int(h * s) // 2 * 2))
            if vw is None:
                vw = cv2.VideoWriter(str(out / "overlay" / f"{vp.stem}.mp4"), cv2.VideoWriter_fourcc(*"mp4v"),
                                     1 / a.interval, (vis.shape[1], vis.shape[0]))
            vw.write(vis)
            rows.append(row)
        if vw is not None:
            vw.release()
        with open(out / "raw" / f"{vp.stem}.jsonl", "w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        run["videos"][vp.stem] = {"photos": len(rows), "gpu_mem_mb": gpu_mem_mb(),
                                  **{f"{k}_ms_median": round(float(np.median(v)), 1) if v else None for k, v in ms.items()},
                                  **{f"{k}_ms_p95": round(float(np.percentile(v, 95)), 1) if v else None for k, v in ms.items()}}
        print(vp.stem, run["videos"][vp.stem], flush=True)
    run["torch_max_alloc_mb"] = round(torch.cuda.max_memory_allocated() / 2**20) if torch.cuda.is_available() else None
    run["finished"] = time.strftime("%Y-%m-%d %H:%M:%S")
    (out / "run.json").write_text(json.dumps(run, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()

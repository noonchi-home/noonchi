"""Build a private camera-space depth sidecar from an installed replay (OpenCV, numpy, onnxruntime)."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("take", type=Path, help="Private replay folder with take.json and video.mp4")
    parser.add_argument("model", type=Path, help="Depth Anything V2 Small ONNX")
    args = parser.parse_args()
    video = args.take / "video.mp4"
    meta = json.loads((args.take / "take.json").read_text(encoding="utf-8"))
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 3
    opts.inter_op_num_threads = 1
    net = ort.InferenceSession(str(args.model), opts, providers=["CPUExecutionProvider"])
    key = net.get_inputs()[0].name
    cap = cv2.VideoCapture(str(video))
    mean = np.array([.485, .456, .406], np.float32)
    std = np.array([.229, .224, .225], np.float32)
    samples, times = [], []
    while cap.grab():
        ms = round(cap.get(cv2.CAP_PROP_POS_MSEC))
        if times and ms < times[-1] + 190:
            continue
        ok, frame = cap.retrieve()
        if not ok:
            raise ValueError(f"Could not decode video at {ms} ms")
        rgb = cv2.cvtColor(cv2.resize(frame, (336,196), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        x = ((rgb.astype(np.float32) / 255 - mean) / std).transpose(2,0,1)
        disparity = net.run(None, {key: np.ascontiguousarray(x[None])})[0].squeeze()
        d = cv2.resize(disparity, (96,54), interpolation=cv2.INTER_AREA)
        lo, hi = np.percentile(d, [1,99])
        if not np.isfinite(d).all() or hi <= lo:
            raise ValueError(f"No relative depth at {ms} ms")
        samples.append(np.rint(np.clip((d-lo)/(hi-lo),0,1)*255).astype(np.uint8))
        times.append(ms)
    expected = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps = cap.get(cv2.CAP_PROP_FPS)
    cap.release()
    if not times or times[-1] + 250 < 1000*(expected-1)/fps:
        raise ValueError("Incomplete depth timeline")
    # Single-channel PNG, row-major samples in tiles; no RGB frames in the sidecar.
    cols = 16
    atlas = np.zeros((((len(times)+cols-1)//cols)*54, cols*96), np.uint8)
    for i, sample in enumerate(samples):
        x, y = (i%cols)*96, (i//cols)*54
        atlas[y:y+54,x:x+96] = sample
    ok, png = cv2.imencode(".png", atlas)
    if not ok:
        raise ValueError("Could not encode atlas")
    with video.open("rb") as f:
        video_sha = hashlib.file_digest(f, "sha256").hexdigest()
    output = dict(version=1, film=meta["film"], videoSha256=video_sha, width=96, height=54, columns=cols,
                  times=times, png=base64.b64encode(png).decode("ascii"))
    target = args.take / "surface.json"
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(output, separators=(",",":")), encoding="utf-8")
    os.replace(temp, target)
    print(len(times), "samples,", times[-1], "ms,", target.stat().st_size, "bytes", flush=True)


if __name__ == "__main__":
    main()

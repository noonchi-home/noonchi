"""Build the 09 direction track from the original replay video.

Requires ffmpeg, numpy and opencv-python-headless. Pass the SHA-checked
source MP4 and the output JSON path. No frames are written to disk.
"""
import argparse
import hashlib
import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np

FILM = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594"
MEDIA_SHA256 = "e562985c11a998a31c165a4555cc610b7d4c3a4794ba07cc0da9b14c773605e1"
DURATION_MS = 116400
STEP_MS = 100
WIDTH, HEIGHT = 384, 216
FOCAL = (HEIGHT / 2) / math.tan(math.radians(20))

# Film-ms, unwrapped twin yaw, pitch, visible landmark.
# The reviewed rays are approximate. The held camera and the registered twin
# path differ most while walking close to objects.
ANCHORS = [
    (0, 180, -8, "refrigerator through the kitchen entry"),
    (6000, 118, -15, "dining table with living room behind"),
    (37000, 112, -12, "living-room armchairs and sofa beyond the table"),
    (48000, 112.3, -12.7, "same dining and living-room framing"),
    (48500, 114.5, -13, "same dining and living-room framing before walking"),
    (52000, 155, -21, "kitchen-entry frame at the right of the dining table"),
    (53000, 114, -31, "table edge with living-room armchairs beyond"),
    (54000, 67, -41, "right side of the dining table and the living-room floor"),
    (55500, -15, -47, "tabletop with dish cabinet at upper left"),
    (59000, -17.8, -49, "same tabletop framed during the reach"),
    (62500, -19, -23, "dish cabinet and tabletop behind the lifted cup"),
    (63400, 43, -27, "turn from the dish cabinet toward the divider"),
    (64200, 103, -30, "calligraphy on the dining and kitchen divider"),
    (65000, 156, -33, "kitchen doorway"),
    (66600, 183, -33, "kitchen entry and refrigerator"),
    (68300, 189, -31, "refrigerator with the sink counter to its right"),
    (70200, 215, -40, "approach along the sink counter"),
    (72600, 203, -52, "sink basin and faucet"),
    (79200, 199, -48, "sink seen from the same end of the counter"),
    (80200, 147, -41, "counter to the left of the sink"),
    (81300, 90, -33, "refrigerator and kitchen cabinet while leaving the sink"),
    (82300, 59, -23, "cabinet at the kitchen exit"),
    (84000, 20, -18, "dining table and dish cabinet through the kitchen doorway"),
    (85200, 18, -19, "dish cabinet beyond the dining table"),
    (87200, 99, -14, "living-room armchairs between TV and sofa"),
    (89000, 110, -18, "sofa past the armchairs"),
    (91000, 173, -16, "hall opening beside the sofa"),
    (92000, 152, -16, "turn back from the hall to the sofa"),
    (93000, 102, -12, "sofa and curtain during the return pan"),
    (94200, 58, -9, "TV left of the coffee table and sofa"),
    (99000, 55, -7, "TV left of center before the resident walks away"),
    (104000, 7.5, -10, "TV at right edge during the pan toward the hall"),
    (106000, -16, -12, "hall cabinet and dining-room opening"),
    (110000, 40, -9, "TV near center after the turn back"),
    (116400, 44, -9, "same TV and coffee-table framing through the end"),
]

# These intervals include identifiable background motion. During the other
# intervals the cup occludes the center or translation past near furniture
# dominates flow, so interpolate reviewed orientations.
MOTION = [
    (0, 48500), (48500, 52000), (54000, 55500),
    (55500, 62500), (72600, 79200),
    (84000, 87200), (89000, 91000), (92000, 94200),
    (94200, 116400),
]


def frame_motion(prev, curr):
    points = cv2.goodFeaturesToTrack(prev, 500, .012, 7, blockSize=5)
    if points is None or len(points) < 12:
        return (0, 0)
    params = dict(winSize=(19, 19), maxLevel=3)
    forward, ok, _ = cv2.calcOpticalFlowPyrLK(prev, curr, points, None, **params)
    backward, back_ok, _ = cv2.calcOpticalFlowPyrLK(curr, prev, forward, None, **params)
    stable = (ok.ravel() > 0) & (back_ok.ravel() > 0) & (
        np.linalg.norm((backward - points).reshape(-1, 2), axis=1) < 1.2
    )
    a, b = points[stable].reshape(-1, 2), forward[stable].reshape(-1, 2)
    if len(a) < 12:
        return (0, 0)
    transform, inliers = cv2.findHomography(a, b, cv2.RANSAC, 1.7)
    if transform is None or np.count_nonzero(inliers) < max(12, len(a) * .55):
        return (0, 0)
    cx, cy = WIDTH / 2, HEIGHT / 2
    center = transform @ np.array([cx, cy, 1])
    if abs(center[2]) < 1e-6:
        return (0, 0)
    dx, dy = center[:2] / center[2] - [cx, cy]
    return (-math.degrees(math.atan2(dx, FOCAL)), math.degrees(math.atan2(dy, FOCAL)))


def read_motion(source):
    cv2.setNumThreads(1)
    cv2.setRNGSeed(0)
    command = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-threads", "3",
        "-i", str(source), "-vf", f"fps=10:start_time=0,scale={WIDTH}:{HEIGHT}",
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ]
    relative = [(0, 0)]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as stream:
        prev = None
        while raw := stream.stdout.read(WIDTH * HEIGHT):
            curr = np.frombuffer(raw, dtype=np.uint8).reshape(HEIGHT, WIDTH)
            if prev is not None:
                relative.append(frame_motion(prev, curr))
            prev = curr
        if stream.wait() != 0:
            raise ValueError("ffmpeg could not decode the source")
    if len(relative) != DURATION_MS // STEP_MS:
        raise ValueError(f"expected {DURATION_MS // STEP_MS} frames, got {len(relative)}")
    integrated = np.cumsum([*relative, (0, 0)], axis=0)
    # Center the filter so playback does not lead or lag the source.
    weights = np.array([1, 2, 3, 2, 1]) / 9
    return np.stack([
        np.convolve(np.pad(axis, 2, mode="edge"), weights, mode="valid")
        for axis in integrated.T
    ], axis=1)


def calibrated_samples(integrated):
    for a, b in zip(ANCHORS, ANCHORS[1:]):
        start, stop = a[0], b[0]
        origin, target = np.array(a[1:3]), np.array(b[1:3])
        ms = np.arange(start, stop, STEP_MS)
        fraction = ((ms - start) / (stop - start))[:, None]
        line = origin + fraction * (target - origin)
        if any(left <= start and stop <= right for left, right in MOTION):
            measured = integrated[ms // STEP_MS]
            first, last = integrated[start // STEP_MS], integrated[stop // STEP_MS]
            line += measured - (first + fraction * (last - first))
        for t, (yaw, pitch) in zip(ms, line):
            yield [int(t), round(float(yaw), 2), round(float(pitch), 2)]
    yield list(ANCHORS[-1][:3])


def simplify(samples, tolerance=.28):
    """Keep the endpoints and enough measured samples for linear playback."""
    if len(samples) <= 2:
        return samples
    a, b = np.array(samples[0]), np.array(samples[-1])
    mid = np.array(samples[1:-1])
    ratio = ((mid[:, 0] - a[0]) / (b[0] - a[0]))[:, None]
    error = np.max(np.abs(mid[:, 1:] - (a[1:] + ratio * (b[1:] - a[1:]))), axis=1)
    i = int(np.argmax(error))
    if error[i] <= tolerance:
        return [samples[0], samples[-1]]
    return [*simplify(samples[:i + 2], tolerance)[:-1], *simplify(samples[i + 1:], tolerance)]


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    with args.source.open("rb") as source:
        media_hash = hashlib.file_digest(source, "sha256").hexdigest()
    if media_hash != MEDIA_SHA256:
        cli.error(f"expected the reviewed MP4 ({MEDIA_SHA256}), got {media_hash}")
    samples = simplify(list(calibrated_samples(read_motion(args.source))))
    output = {
        "filmSha": FILM,
        "mediaSha256": media_hash,
        "samples": samples,
    }
    header = json.dumps(output, indent=2).split('  "samples"')[0]
    rows = ",\n".join("    " + json.dumps(sample) for sample in samples)
    args.output.write_text(header + '  "samples": [\n' + rows + "\n  ]\n}\n", encoding="utf-8")


if __name__ == "__main__":
    main()

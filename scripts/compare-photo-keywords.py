"""Replay Seokjun's four saved observations through the app worker and compare its output."""
import argparse
from collections import Counter
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

VIDEOS = ("kw-water2", "kw-tv", "kw-reenter", "kw-s3")
RUN = Path("runs/interval-2026-12-09")
ACC = RUN / "recheck/p0.2-fixed2-two/acc"
WORKER = Path(__file__).resolve().parents[1] / "services/photo-keywords/worker.py"


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def event_key(event):
    return (round(event["t"], 3), event["kind"], event["atom"], round(event["known"], 3))


def replay(root, geometry, video):
    rooms = load(root / "answers/rooms.json")[video]
    boundaries = sorted({t for _, start, end in rooms for t in (start, end)})
    switches = [e["t"] for e in load(root / f"answers/{video}.json").get("events", []) if e["what"].startswith("TV")]
    raw = root / RUN / "full/p0.2-fixed2/raw" / f"{video}.jsonl.gz"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    if geometry:
        env["PHOTO_KEYWORDS_GEOMETRY_DIR"] = str(geometry.resolve())
    else:
        env.pop("PHOTO_KEYWORDS_GEOMETRY_DIR", None)
    events, sheets = Counter(), {}
    with gzip.open(raw, "rt", encoding="utf-8") as rows, subprocess.Popen(
        [sys.executable, "-u", str(WORKER), "--replay-raw"], env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
    ) as process:
        try:
            for count, line in enumerate(rows, 1):
                row = json.loads(line)
                t = row["t"]
                at = round(1000 * t)
                room = next((name for name, start, end in rooms if start <= t < end), None)
                req = {"raw": row, "at_ms": at, "session": video, "clip": video, "room": room,
                       "room_at_ms": round(1000 * max((s for s in boundaries if s <= t), default=0)),
                       "tv_on": bool(sum(s <= t for s in switches) % 2),
                       "tv_at_ms": round(1000 * max((s for s in switches if s <= t), default=0))}
                process.stdin.write(json.dumps(req) + "\n")
                process.stdin.flush()
                reply = json.loads(process.stdout.readline())
                if reply.get("error") or reply["at_ms"] != at:
                    raise ValueError(f"{video} {t}s: {reply}")
                events.update(map(event_key, reply["events"]))
                if reply["text"] is not None:
                    sheets[reply["judgment_ms"]] = reply["text"]
            process.stdin.write(json.dumps({"at_ms": at + 200, "session": video, "finish": True}) + "\n")
            process.stdin.flush()
            final = json.loads(process.stdout.readline())
            if final.get("error"):
                raise ValueError(f"{video} EOF: {final['error']}")
            events.update(map(event_key, final["events"]))
        finally:
            process.stdin.close()
        if process.wait() != 0:
            raise RuntimeError(f"{video}: worker exited with {process.returncode}")
    return count, events, sheets


def batch_2d(root, video):
    """Use the port's original offline pilot code with the same missing camera/depth inputs."""
    import keywords
    from geometry import FrameWorld
    from objects import Memory

    def memory_without_geometry(rows, world, step):
        return Memory(keywords.OBJECTS, FrameWorld(), None, step)

    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / f"{video}.jsonl"
        with gzip.open(root / RUN / f"full/p0.2-fixed2/raw/{video}.jsonl.gz") as source, raw.open("wb") as target:
            shutil.copyfileobj(source, target)
        with patch.object(keywords, "memory_for", memory_without_geometry):
            result = keywords.run(raw, tmp, None)
    return result


def render_batch(root, video, result):
    import judge_text
    sheets = {}
    with patch.object(judge_text, "ANSWERS", root / "answers"):
        for tick in range(2000, round(result["end"] * 1000), 2000):
            t = tick / 1000
            spans, renames = judge_text.all_spans(video, "ours", judge_text.known_by(result, t), result["end"])
            sheets[tick] = judge_text.render(spans, t, result["end"], renames=renames)
    return sheets


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="the 2026-12-08_photo-judge-interval-aws folder")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--geometry", type=Path, help="worlds/<video> sidecar parent from the reference S3 bundle")
    modes.add_argument("--baseline-2d", action="store_true", help="compare with the original batch rules given no camera or depth")
    args = parser.parse_args()
    sys.path.insert(0, str(WORKER.parent))
    if args.geometry:
        for video in VIDEOS:
            for filename in ("twin_pose.npz", "camera_path.json", "depth.npz"):
                if not (args.geometry / video / filename).is_file():
                    parser.error(f"missing {args.geometry / video / filename}")
    mode = "2D batch and streaming" if args.baseline_2d else args.geometry or "2D streaming vs 3D reference"
    print("comparison:", mode, flush=True)
    sheet_file = args.reference / ACC / "sheet-ours.jsonl"
    reference_rows = [json.loads(line) for line in sheet_file.read_text(encoding="utf-8").splitlines()]
    different = False
    for video in VIDEOS:
        count, actual, sheets = replay(args.reference, args.geometry, video)
        baseline = batch_2d(args.reference, video) if args.baseline_2d else load(args.reference / ACC / f"keywords-3d/{video}.json")
        expected = Counter(map(event_key, baseline["events"]))
        expected_sheets = render_batch(args.reference, video, baseline)
        ticks = sorted(sheets.keys() | expected_sheets.keys())
        mismatches = [t for t in ticks if sheets.get(t) != expected_sheets.get(t)]
        missing, extra = expected - actual, actual - expected
        print(f"{video}: {count} frames, expected events {expected.total()}, missing {missing.total()}, extra {extra.total()}, "
              f"exact texts {len(ticks) - len(mismatches)}/{len(ticks)}", flush=True)
        if not args.baseline_2d:
            # Published GPU sheets include real scheduler and inference latency.
            archived = [r for r in reference_rows if r["video"] == video]
            matches = sum(sheets.get(round(r["t"] / 2) * 2000) == r["text"] for r in archived)
            print(f"  exact archived GPU texts at nearest tick: {matches}/{len(archived)}", flush=True)
        if missing or extra or mismatches:
            different = True
            missing_lines = Counter(e[:3] for e in missing.elements())
            extra_lines = Counter(e[:3] for e in extra.elements())
            same_event = missing_lines & extra_lines
            if same_event:
                print("  same event and effective time, different confirmation time:", same_event.total(), flush=True)
            print("  first missing:", next(iter(missing), None), "first extra:", next(iter(extra), None),
                  "first different text (ms):", next(iter(mismatches), None), flush=True)
    return int(different)


if __name__ == "__main__":
    sys.exit(main())

"""Prepare original recordings for the existing phone video input. Run under npm run heavy."""

import argparse
import hashlib
import json
import os
import subprocess
import unicodedata
import uuid
from pathlib import Path


def probe(path):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name",
         "-of", "json", str(path)], capture_output=True, check=True, encoding="utf-8")
    return json.loads(result.stdout)


def prepare(source, output):
    source = source.resolve(strict=True)
    output = output.resolve()
    if source == output or source in output.parents:
        raise ValueError("Choose an output directory outside the original recordings.")
    output.mkdir(parents=True, exist_ok=True)
    clips = []
    for path in sorted(source.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in {".mov", ".mp4", ".webm"}:
            continue
        relative = path.relative_to(source).as_posix()
        if "감독판" in unicodedata.normalize("NFC", relative):
            clips.append({"source": relative, "excluded": "director_cut"})
            continue
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        info = probe(path)
        duration = round(float(info["format"]["duration"]) * 1000)
        name = digest + ".mp4"
        dest = output / name
        if not dest.exists():
            temp = output / (uuid.uuid4().hex + ".mp4")
            try:
                subprocess.run([
                    "ffmpeg", "-nostdin", "-v", "error", "-threads", "2", "-i", str(path),
                    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
                    "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-threads", "2", "-preset", "veryfast", "-crf", "19", "-c:a", "aac",
                    "-movflags", "+faststart", str(temp)], check=True)
                temp.replace(dest)
            finally:
                temp.unlink(missing_ok=True)
        clips.append({"source": relative, "ref": digest, "durationMs": duration,
                      "phone": "/phone/?clip=" + name})
        print(relative, duration, flush=True)
    if not any("ref" in row for row in clips):
        raise ValueError("No source recordings found.")
    temp = output / (uuid.uuid4().hex + ".json")
    try:
        temp.write_text(json.dumps(clips, ensure_ascii=False, indent=2), encoding="utf-8")
        temp.replace(output / "sources.json")
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not os.environ.get("TWIN3D_HEAVY_PID"):
        parser.error("Run with npm run heavy -- python scripts/import-session-videos.py SOURCE OUTPUT")
    prepare(args.source, args.output)

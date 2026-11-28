import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { join, parse } from "node:path";
import type { CameraInput, ManualEvidence } from "../contract/manual-learning.js";

interface VideoFile { stamp: string; digest: Promise<string | null>; ref: string | null }
/** Links a World State capture to its source frame. Clock time alone cannot distinguish a second playback. */
export class VideoEvidence {
  private readonly files = new Map<string, VideoFile>();
  private readonly frames = new Map<number, { file?: VideoFile; offsetMs: number }>();
  constructor(private readonly dir: string) {}
  private originalRef(name: string): string | null {
    if (!/^[0-9a-f]{64}\.mp4$/.test(name)) return null;
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(this.dir, "sources.json"), "utf8"));
      if (!Array.isArray(manifest)) return null;
      const digest = parse(name).name;
      const match = manifest.find(row => row && !row.excluded && row.ref === digest && row.phone === "/phone/?clip=" + name
        && typeof row.source === "string" && row.source.length > 0 && Number.isFinite(row.durationMs) && row.durationMs > 0);
      return match ? "sha256:" + digest : null;
    } catch { return null; }
  }
  open(name: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{1,64}\.(mp4|webm)$/.test(name)) return Promise.resolve(null);
    const path = join(this.dir, name);
    try {
      const info = statSync(path);
      if (!info.isFile()) return Promise.resolve(null);
      const stamp = JSON.stringify([info.size, info.mtimeMs, info.ino]);
      const known = this.files.get(name);
      if (known?.stamp === stamp) return known.digest;
      const original = this.originalRef(name);
      const file: VideoFile = {stamp, ref: original, digest: Promise.resolve(original)};
      this.files.set(name, file);
      if (original) return file.digest;
      file.digest = (async () => {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        const final = statSync(path);
        if (JSON.stringify([final.size, final.mtimeMs, final.ino]) !== stamp) return null;
        return file.ref = "sha256:" + hash.digest("hex");
      })().catch(() => null);
      return file.digest;
    } catch { return Promise.resolve(null); }
  }
  mark(at: number, media?: { clip: string; offsetMs: number }): void {
    let file = media && this.files.get(media.clip);
    if (media && !file) { void this.open(media.clip); file = this.files.get(media.clip); }
    this.frames.set(at, { file, offsetMs: media?.offsetMs ?? 0 });
    if (this.frames.size > 2048) this.frames.delete(this.frames.keys().next().value!);
  }
  at(captureMs: number): (ManualEvidence & { medium: "video" }) | null {
    const frame = this.frames.get(captureMs);
    return frame?.file?.ref ? { ref: frame.file.ref, offsetMs: frame.offsetMs, medium: "video" } : null;
  }
  recorded(captureMs: number): boolean { return this.frames.has(captureMs); }
}

/** A delayed camera answer belongs to its captured frame even after the phone changes inputs. */
export function cameraInput(frames: VideoEvidence | null, live: boolean, liveRef: string, observedMs: number, captureMs?: number | null): CameraInput {
  if (frames?.recorded(observedMs)) return {source:"video", evidence:frames.at(observedMs)};
  if (captureMs != null && frames?.recorded(captureMs)) return {source:"video", evidence:frames.at(captureMs)};
  return live ? {source:"camera", evidence:{ref:liveRef, offsetMs:observedMs, medium:"phone"}} : {source:"video", evidence:null};
}

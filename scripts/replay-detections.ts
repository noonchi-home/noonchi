// 다시 보기 폴더의 영상(video.mp4)에 YOLO를 돌려 프레임별 물체 모양(seen.json)을 남긴다. 대시보드 Vision 화면이 영상 위에 그린다
// (ui/src/dashboard/film-seen.ts). 이 PC의 모델(models/)만 쓴다. 무거운 일이라 npm run heavy로 돌린다.
//
//   npm run heavy -- npx tsx scripts/replay-detections.ts --replay <RUNTIME_DIR>/replays/<id> [--fps 10] [--width 960]
//
// frames[i]는 영상 시각 i × stepMs(= 1000 / fps)의 프레임이다. 모양은 라이브와 같은 기준(src/world/accept.ts)을 넘은 감지만 남긴다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { DETECTOR_MODEL, MODELS_DIR, OnnxDetector } from "../src/observe/detector.js";
import { accepts } from "../src/world/index.js";

const take = z.object({ film: z.string().regex(/^[a-f0-9]{64}$/) });

async function detect(options: { replay: string; fps: number; width: number }) {
  const { replay, fps, width } = options;
  const { film } = take.parse(JSON.parse(readFileSync(join(replay, "take.json"), "utf8")));
  const video = join(replay, "video.mp4");
  assert.ok(existsSync(video), "The replay has no film: " + video);
  assert.ok(Number.isInteger(1000 / fps), "fps must divide 1000 ms evenly");
  const work = mkdtempSync(join(tmpdir(), "noonchi-seen-"));
  const detector = await OnnxDetector.create({ modelPath: join(MODELS_DIR, DETECTOR_MODEL.file), posePath: null });
  try {
    // fps 필터는 출력 프레임 n을 영상 시각 n / fps에 가장 가까운 원본 프레임으로 채운다
    execFileSync("ffmpeg", ["-v", "error", "-i", video, "-vf", `fps=${fps},scale=${width}:-2`, "-q:v", "3", join(work, "%06d.jpg")], { stdio: "inherit" });
    const files = readdirSync(work).filter(name => name.endsWith(".jpg")).sort();
    assert.ok(files.length > 0, "No frames were read from the film");
    const frames: unknown[] = [];
    let frame: { width: number; height: number } | null = null;
    let shapes = 0;
    for (const [index, name] of files.entries()) {
      const result = await detector.detect(readFileSync(join(work, name)));
      frame ??= { width: result.width, height: result.height };
      assert.deepEqual({ width: result.width, height: result.height }, frame, "Frame size changed within the film");
      const kept = result.detections.filter(d => accepts(d)).map(({ label, score, mask }) => ({ label, score: Math.round(score * 1000) / 1000, mask }));
      shapes += kept.length;
      frames.push(kept);
      if (index % 200 === 0) console.log(`frame ${index}/${files.length}`);
    }
    const target = join(replay, "seen.json");
    writeFileSync(target + ".part", JSON.stringify({ version: 1, film, model: detector.name, provider: detector.provider, stepMs: 1000 / fps, frame, frames }));
    renameSync(target + ".part", target);
    console.log("Wrote", target, "frames", frames.length, "shapes", shapes, "with", detector.name, "on", detector.provider);
  } finally {
    await detector.close();
    rmSync(work, { recursive: true, force: true });
  }
}

const { values } = parseArgs({ options: { replay: { type: "string" }, fps: { type: "string", default: "10" }, width: { type: "string", default: "960" } } });
assert.ok(values.replay, "--replay is required");
await detect({ replay: resolve(values.replay), fps: Number(values.fps), width: Number(values.width) });

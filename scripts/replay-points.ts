// 다시 보기 폴더의 영상(video.mp4)에서 특징점을 찾아 따라가고 프레임별 자리(points.json)를 남긴다. 대시보드 Vision 화면이 영상 위에
// 점으로 그린다(ui/src/dashboard/film-points.ts). 폰 VIO의 특징점 추적을 영상만으로 본뜬 프로토타입이다(src/shared/feature-track.ts).
//
//   npx tsx scripts/replay-points.ts --replay <RUNTIME_DIR>/replays/<id> [--fps 10] [--width 320]
//
// 폴더에 물체 모양(seen.json, scripts/replay-detections.ts)이 있으면 사람 위에는 점을 두지 않는다: 움직이는 사람은 집의 기준이 못 된다.
// frames[i]는 영상 시각 i × stepMs(= 1000 / fps)의 점이고 [id, x, y, id, x, y, …]로 잇는다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { Mask } from "../src/contract/observe.js";
import { FeatureTracker, type Blocked } from "../src/shared/feature-track.js";
import { maskCells } from "../src/shared/mask.js";

const take = z.object({ film: z.string().regex(/^[a-f0-9]{64}$/) });
const seen = z.object({
  film: z.string(), stepMs: z.number().positive(), frame: z.object({ width: z.number().positive(), height: z.number().positive() }),
  frames: z.array(z.array(z.object({ label: z.string(), mask: z.custom<Mask>() }))),
});
/** 사람 모양 둘레 이만큼(추적 그림 px)도 사람으로 본다: 사람 테두리에 걸린 모서리는 사람과 같이 움직인다. */
const PERSON_MARGIN = 6;

/** 영상 시각 ms에 사람이 있는 자리(추적 그림 px). 물체 모양 파일이 없으면 undefined. */
function peopleAt(replay: string, film: string, width: number): ((ms: number) => Blocked) | undefined {
  const file = join(replay, "seen.json");
  if (!existsSync(file)) return undefined;
  const data = seen.parse(JSON.parse(readFileSync(file, "utf8")));
  assert.equal(data.film, film, "seen.json is of another film");
  const scale = data.frame.width / width;
  return ms => {
    const people = (data.frames[Math.round(ms / data.stepMs)] ?? []).filter(shape => shape.label === "person" && shape.mask.cols > 0 && shape.mask.rows > 0)
      .map(shape => ({ mask: shape.mask, cells: maskCells(shape.mask) }));
    const inside = (x: number, y: number) => people.some(({ mask, cells }) => {
      const col = Math.floor(((x * scale - mask.at[0]) / mask.at[2]) * mask.cols), row = Math.floor(((y * scale - mask.at[1]) / mask.at[3]) * mask.rows);
      return col >= 0 && col < mask.cols && row >= 0 && row < mask.rows && cells[row * mask.cols + col] === 1;
    });
    return (x, y) => people.length > 0 && (inside(x, y) || inside(x - PERSON_MARGIN, y) || inside(x + PERSON_MARGIN, y) ||
      inside(x, y - PERSON_MARGIN) || inside(x, y + PERSON_MARGIN));
  };
}

function track(options: { replay: string; fps: number; width: number }) {
  const { replay, fps, width } = options;
  const { film } = take.parse(JSON.parse(readFileSync(join(replay, "take.json"), "utf8")));
  const video = join(replay, "video.mp4");
  assert.ok(existsSync(video), "The replay has no film: " + video);
  assert.ok(Number.isInteger(1000 / fps), "fps must divide 1000 ms evenly");
  const [filmWidth, filmHeight] = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", video],
    { encoding: "utf8" }).trim().split(",").map(Number);
  assert.ok(filmWidth > 0 && filmHeight > 0, "The film's size could not be read");
  const height = Math.round((width * filmHeight) / filmWidth / 2) * 2;
  const work = mkdtempSync(join(tmpdir(), "noonchi-points-"));
  try {
    // fps 필터는 출력 프레임 n을 영상 시각 n / fps에 가장 가까운 원본 프레임으로 채운다
    const raw = join(work, "gray.raw");
    execFileSync("ffmpeg", ["-v", "error", "-i", video, "-vf", `fps=${fps},scale=${width}:${height}`, "-f", "rawvideo", "-pix_fmt", "gray", raw], { stdio: "inherit" });
    const count = statSync(raw).size / (width * height);
    assert.ok(Number.isInteger(count) && count > 0, "No frames were read from the film");
    const tracker = new FeatureTracker(width, height);
    const people = peopleAt(replay, film, width);
    const frames: number[][] = [];
    const gray = new Uint8Array(width * height);
    const file = openSync(raw, "r");
    let shown = 0;
    try {
      for (let index = 0; index < count; index++) {
        assert.equal(readSync(file, gray, 0, gray.length, index * gray.length), gray.length, "The frame was cut short");
        const step = tracker.step(gray, people?.((index * 1000) / fps));
        frames.push(step.points.flatMap(point => [point.id, point.x, point.y]));
        shown += step.points.length;
        if (index % 200 === 0) console.log(`frame ${index}/${count}`);
      }
    } finally {
      closeSync(file);
    }
    const target = join(replay, "points.json");
    writeFileSync(target + ".part", JSON.stringify({ version: 1, film, stepMs: 1000 / fps, frame: { width, height }, frames }));
    renameSync(target + ".part", target);
    console.log("Wrote", target, "frames", frames.length, "points per frame", Math.round(shown / frames.length), people ? "people left out" : "no seen.json: people not left out");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const { values } = parseArgs({ options: { replay: { type: "string" }, fps: { type: "string", default: "10" }, width: { type: "string", default: "320" } } });
assert.ok(values.replay, "--replay is required");
track({ replay: resolve(values.replay), fps: Number(values.fps), width: Number(values.width) });

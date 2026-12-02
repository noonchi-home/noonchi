import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runFootageBatches } from "../scripts/footage-batches.js";
import { ProductionSceneCache } from "../scripts/production-scene-cache.js";

const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

it("requires the model's exact original photos to have arrived in this playback", async () => {
  const work = mkdtempSync(join(tmpdir(), "scene-inputs-"));
  try {
    const file = join(work, "source.mkv");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x32:r=10",
      "-frames:v", "5", "-c:v", "ffv1", "-threads", "1", file], { windowsHide: true });
    const source = hash(readFileSync(file)), clip = source + ".mp4";
    const output = join(work, source), images = join(output, "packets");
    mkdirSync(images, { recursive: true });
    const all: {offsetMs:number; jpegSha:string}[] = [];
    await runFootageBatches({ file, output, batchSize:5, overlap:0, sourceRef:source,
      profile:"production-scene-" + hash("fixture"), analyze: async ({frames}) => {
        for (const f of frames) all.push({offsetMs:f.ptsMs, jpegSha:hash(f.jpeg)});
        const packets = frames.map(f => {
          const current = all[f.index]!;
          const sceneInputs = [undefined, [all[0],current], [{...all[0],jpegSha:hash("wrong")}, current],
            [all[4],current], [current,all[0],current]][f.index];
          const body = JSON.stringify({offsetMs:f.ptsMs,firstOffsetMs:0,graph:{relations:[]},sceneInputs});
          writeFileSync(join(images, f.index + ".json"), body);
          writeFileSync(join(images, f.index + ".jpg"), f.jpeg);
          return {...current,index:f.index,height:f.height,width:f.width,scene:true,dataSha:hash(body)};
        });
        return {packets};
      } });
    const cache = new ProductionSceneCache(work);
    const deliver = (index:number) => cache.match(clip, all[index]!.offsetMs, all[index]!.jpegSha);
    cache.begin(clip);
    expect(() => deliver(1)).toThrow();
    expect(deliver(0)?.sceneInputs).toBeUndefined();
    expect(deliver(1)?.sceneInputs).toEqual(all.slice(0,2));
    expect(() => deliver(2)).toThrow();
    expect(() => deliver(3)).toThrow();
    expect(() => deliver(4)).toThrow();
    cache.begin(clip);
    expect(() => deliver(1)).toThrow();
  } finally {
    rmSync(work, { recursive:true, force:true });
  }
}, 30_000);

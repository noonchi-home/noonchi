import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { listenRetry } from "../src/shared/net.js";
import { startFakeOpenAI } from "../scripts/fake-openai.js";
import { runFootageBatches } from "../scripts/footage-batches.js";
import { prepareProductionScenes, ProductionSceneCache } from "../scripts/production-scene-cache.js";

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

it("uses remote perception for new scenes and reuses checkpoints only at the same pinned deployment revision", async () => {
  const work = mkdtempSync(join(tmpdir(), "remote-scenes-"));
  const calls: string[] = [];
  const yolo = createServer(async (req, res) => {
    const target = req.url ?? "";
    if (target !== "/detector/v2/models/yolo26s-seg/infer") {
      res.writeHead(404).end();
      return;
    }
    for await (const _ of req) { /* Consume the inference tensor before responding. */ }
    calls.push(target);
    const outputs = [
      { name: "output0", shape: [1, 116, 8400], bytes: 3_897_600 },
      { name: "output1", shape: [1, 32, 160, 160], bytes: 3_276_800 },
    ];
    const metadata = JSON.stringify({ model_name: "yolo26s-seg", model_version: "1", outputs: outputs.map(({ bytes, ...output }) => ({
      ...output, datatype: "FP32", parameters: { binary_data_size: bytes },
    })) });
    res.writeHead(200, { "content-type": "application/octet-stream", "Inference-Header-Content-Length": Buffer.byteLength(metadata) });
    res.write(metadata);
    res.end(Buffer.alloc(7_174_400));
  });
  const vlm = await startFakeOpenAI();
  try {
    const { port } = await listenRetry(yolo, 0, "127.0.0.1");
    const file = join(work, "source.mkv");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x32:r=10",
      "-frames:v", "2", "-c:v", "ffv1", "-threads", "1", file], { windowsHide: true });
    const env = {
      PERCEPTION_MODE: "aws-gpu", ENGINE_FRAME_MS: "500", BRAIN_YOLO_PATH: join(work, "missing.onnx"),
      YOLO_BASE_URL: `http://127.0.0.1:${port}/detector`, YOLO_POSE_MODEL: "off", YOLO_API_KEY: "first-yolo-key",
      VLM_BASE_URL: vlm.url + "/v1", VLM_API_KEY: "first-vlm-key",
    };
    const pinned = join(work, "pinned");
    const revision = { ...env, PERCEPTION_CACHE_REVISION: "deployment-1" };
    const first = await prepareProductionScenes(file, pinned, revision);
    expect(first.complete).toBe(true);
    expect(calls).toHaveLength(1);
    expect(vlm.requests.map(r => [r.path, r.body.model])).toEqual([["/v1/chat/completions", "vlm"]]);

    await expect(prepareProductionScenes(file, pinned, { ...revision, YOLO_API_KEY: "rotated", VLM_API_KEY: "rotated" })).resolves.toEqual(first);
    for (const override of [{ PERCEPTION_CACHE_REVISION: "deployment-2" }, { YOLO_MODEL: "new-model" },
      { YOLO_POSE_MODEL: "yolo26n-pose" }, { VLM_MODEL: "other-vlm" }, { YOLO_BASE_URL: env.YOLO_BASE_URL + "/other" },
      { VLM_BASE_URL: vlm.url + "/other/v1" }]) {
      await expect(prepareProductionScenes(file, pinned, { ...revision, ...override })).rejects.toThrow(/profile differs/);
    }
    expect(calls).toHaveLength(1);
    expect(vlm.requests).toHaveLength(1);

    const unpinned = join(work, "unpinned");
    const standalone = await prepareProductionScenes(file, unpinned, env);
    await expect(prepareProductionScenes(file, unpinned, env)).rejects.toThrow(/profile differs/);
    expect(calls).toHaveLength(2);
    expect(vlm.requests).toHaveLength(2);
    const clip = standalone.mediaSha256 + ".mp4";
    expect(new ProductionSceneCache(unpinned).coverage(clip).expected).toBe(1);
  } finally {
    yolo.closeAllConnections();
    await Promise.all([new Promise<void>(ok => yolo.close(() => ok())), vlm.close()]);
    rmSync(work, { recursive:true, force:true });
  }
}, 30_000);

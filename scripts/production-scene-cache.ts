import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { EngineFrame, RegisteredPanel } from "../src/contract/observe.js";
import { createInference } from "../src/infer/inference.js";
import { createDetector, detectorSpec, loadObserveConfig, vlmStepMs } from "../src/observe/pipeline.js";
import type { RecordedSceneFrame, RecordingSceneSource } from "../src/observe/recorded-scenes.js";
import { analyzeScene } from "../src/observe/scene.js";
import { readRegisteredPanels } from "./registered-panels.js";
import { accepts } from "../src/world/index.js";
import { readFootageCoverage, readFootageResults, runFootageBatches } from "./footage-batches.js";
import { loadFootageAnalysis } from "./footage-fsm.js";
import { readFootageSequence } from "./footage-sequence.js";
import { readTvSequence } from "./footage-tv-sequence.js";
import { extendCupWindow, rememberCupWindow, type CupWindowMemory } from "./scene-cup-window.js";

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
async function fileSha(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}
interface Packet {
  index: number; offsetMs: number; width: number; height: number;
  jpegSha: string; dataSha: string; scene: boolean;
}
interface Batch {
  packets: Packet[]; history: Packet[]; firstPts: number; lastEngine: number; lastScene: number;
  cupWindow?: CupWindowMemory<Packet>;
}
function checked(path: string, digest: string) {
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), digest, "원본 촬영 캐시 파일이 바뀌었습니다.");
  return bytes;
}

function picturedTv(frame: RecordedSceneFrame, panel: RegisteredPanel, power: "screen_on" | "screen_off") {
  if (!frame.scene) return;
  const detections = frame.detection.detections.filter(accepts);
  if (detections.filter(d => d.label === "tv").length !== 1) return;
  const tv = detections.findIndex(d => d.label === "tv" && d.box.every((v, i) => v === panel.box[i]));
  if (tv < 0) return;
  const id = "d" + (tv + 1);
  const states = frame.scene.observations.filter(o => o.object_id === id).map(o => o.state);
  if (states.includes(power) && !states.includes(power === "screen_on" ? "screen_off" : "screen_on") &&
    !states.includes("not_visible")) return id;
}

/** Only committed complete caches for a SHA-addressed film can serve the recording phone. */
export class ProductionSceneCache implements RecordingSceneSource {
  private readonly loaded = new Map<string, Map<number, Packet>>();
  private readonly received = new Map<string, number[]>();
  private readonly panelAt?: ReturnType<typeof readRegisteredPanels>;
  constructor(private readonly root: string, registration?: {file:string;home:string;viewerFile?:string;remoteFile?:string}) {
    if (registration) this.panelAt=readRegisteredPanels(registration.file,registration.home,registration.viewerFile,registration.remoteFile);
  }
  private directory(clip: string) { return join(this.root, clip.slice(0, -4)); }
  has(clip: string) {
    return /^[a-f0-9]{64}\.mp4$/.test(clip) && existsSync(join(this.directory(clip), "footage.sqlite"));
  }
  private frames(clip: string) {
    assert.ok(this.has(clip));
    let frames = this.loaded.get(clip);
    if (frames) return frames;
    const dir = this.directory(clip);
    const state = readFootageCoverage(dir);
    assert.ok(state.complete && state.covered === state.frames && state.sourceRef === state.mediaSha256 &&
      clip === state.mediaSha256 + ".mp4" && /^production-scene-[a-f0-9]{64}$/.test(state.profile));
    frames = new Map();
    let last = -1;
    for (const b of readFootageResults(dir)) {
      for (const p of (b.result as Batch).packets) {
        assert.ok(Number.isSafeInteger(p.index) && p.index >= b.first && p.index <= b.last &&
          Number.isSafeInteger(p.offsetMs) && p.offsetMs > last);
        frames.set(p.offsetMs, p);
        last = p.offsetMs;
      }
    }
    assert.ok(frames.size && frames.has(0));
    this.loaded.set(clip, frames);
    return frames;
  }
  phoneFrames(clip: string) {
    const dir = this.directory(clip);
    const frames = Array.from(this.frames(clip).values(), p => ({
      width: p.width, height: p.height, offsetMs: p.offsetMs,
      jpeg: checked(join(dir, "packets", p.index + ".jpg"), p.jpegSha).toString("base64"),
    }));
    return JSON.stringify({ clip, frames });
  }
  private readPacket(clip: string, p: Packet): RecordedSceneFrame {
    const result: RecordedSceneFrame = JSON.parse(checked(join(this.directory(clip), "packets", p.index + ".json"), p.dataSha).toString());
    assert.equal(result.offsetMs, p.offsetMs);
    return result;
  }
  match(clip: string, offsetMs: number, jpegSha: string): RecordedSceneFrame | undefined {
    const frames = this.frames(clip);
    const p = frames.get(offsetMs);
    if (!p || p.jpegSha !== jpegSha) return;
    const result = this.readPacket(clip, p);
    const receipts = this.received.get(clip) ?? [];
    const registration=this.panelAt?.(clip,offsetMs,jpegSha,receipts,ms=>this.frames(clip).get(ms)?.jpegSha);
    result.registeredPanel=registration?.registeredPanel;
    result.viewingPosition=registration?.viewingPosition;
    const operation = registration?.remoteOperation;
    const household = result.scene?.household;
    if (operation && household && result.registeredPanel && household.people.length === 1 &&
        household.people[0]?.id === operation.person && household.people[0].attention === "toward_tv" &&
        (!household.remote_off_tv || household.remote_off_tv === operation.tv) &&
        picturedTv(result, result.registeredPanel, "screen_off") === operation.tv) {
      const people = result.detection.detections.filter(accepts)
        .flatMap((det, i) => det.label === "person" ? ["d" + (i + 1)] : []);
      if (people.length === 1 && people[0] === operation.person && operation.precedingPanels.some(photo =>
          picturedTv(this.readPacket(clip, frames.get(photo.offsetMs)!), photo.panel, "screen_on"))) {
        household.remote_off_tv = operation.tv;
      }
    }
    if (result.sceneInputs !== undefined) {
      const inputs = result.sceneInputs;
      assert.ok(result.scene && Array.isArray(inputs) && inputs.at(-1)?.offsetMs === offsetMs);
      let previous = -1;
      for (const item of inputs) {
        assert.ok(item.offsetMs > previous && frames.get(item.offsetMs)?.jpegSha === item.jpegSha &&
          (item.offsetMs === offsetMs || receipts.includes(item.offsetMs)),
          "장면 판단의 원본 사진 시각 또는 SHA가 맞지 않습니다.");
        previous = item.offsetMs;
      }
    }
    receipts.push(offsetMs);
    this.received.set(clip, receipts);
    return result;
  }
  begin(clip: string) { this.frames(clip); this.received.set(clip, []); }
  coverage(clip: string) {
    const expected = [...this.frames(clip).keys()], received = this.received.get(clip) ?? [];
    return { expected: expected.length, received: received.length,
      sceneOffsets: [...this.frames(clip).values()].filter(p => p.scene).map(p => p.offsetMs),
      inOrder: expected.length === received.length && expected.every((ms, i) => ms === received[i]) };
  }
}

export async function prepareProductionScenes(file: string, root: string, env: NodeJS.ProcessEnv, reviewed?: string, sequence?: string, tvSequence?: string) {
  const digest = await fileSha(file);
  const forced = new Set<number>();
  let reviewProfile = "";
  let sequenceProfile = "";
  let tvEvidence: string[] = [];
  assert.ok((!sequence && !tvSequence) || reviewed, "시퀀스와 같은 원본의 전체 판독이 필요합니다.");
  if (reviewed) {
    const analysis = loadFootageAnalysis(reviewed);
    assert.equal(analysis.digest, digest);
    for (const f of analysis.facts) { forced.add(f.fromFrame); forced.add(f.frame); }
    reviewProfile = analysis.coverage.profile;
    if (sequence) {
      const wholeTake = readFootageSequence(reviewed, sequence);
      assert.equal(wholeTake.coverage.mediaSha256, digest);
      for (const frame of wholeTake.anchorFrames) forced.add(frame);
      sequenceProfile = wholeTake.coverage.profile;
    }
    if (tvSequence) {
      const tv = readTvSequence(analysis, tvSequence);
      for (const sight of tv.facts) {
        forced.add(sight.fromFrame);
        forced.add(sight.frame);
      }
      tvEvidence = tv.evidence;
    }
  }
  const config = loadObserveConfig(env);
  const detectorConfig = detectorSpec(env);
  const detectorProfile = await Promise.all([detectorConfig.modelPath, detectorConfig.posePath].map(p => p && existsSync(p) ? fileSha(p) : null));
  const { vlm, endpoints } = createInference(env);
  const moduleHash = (path: string) => sha(readFileSync(fileURLToPath(new URL(path, import.meta.url))));
  const profile = "production-scene-" + sha(JSON.stringify({ sourceCode: moduleHash("./production-scene-cache.ts"),
    cupWindow:moduleHash("./scene-cup-window.ts"), cupRelations:moduleHash("../src/observe/recorded-cup-motion.ts"),
    householdSchema:moduleHash("../src/bus/household-observation.ts"),
    sceneCode: moduleHash("../src/observe/scene.ts"), config, detectorProfile, detectorConfig, reviewProfile, sequenceProfile, tvEvidence, model: vlm.model,
    endpoint: sha(endpoints.vlm.baseUrl), settings: endpoints.vlm.extraBody }));
  const detector = await createDetector(env, line => console.error(line));
  assert.ok(detector, "이 촬영에 사용할 실제 감지 모델을 열지 못했습니다.");
  const output = join(root, digest), dir = join(output, "packets");
  mkdirSync(dir, { recursive: true });
  const write = (name: string, bytes: Buffer) => {
    const path = join(dir, name);
    writeFileSync(path + ".pending", bytes);
    renameSync(path + ".pending", path);
    return sha(bytes);
  };
  try {
    return await runFootageBatches({ file, output, profile, sourceRef: digest, batchSize: 36, overlap: 0, width: 480,
      analyze: async (block, previous) => {
        const prior = previous as Batch | undefined;
        const firstPts = prior?.firstPts ?? block.frames[0].ptsMs;
        let lastEngine = prior?.lastEngine ?? -Infinity, lastScene = prior?.lastScene ?? -Infinity;
        let history = prior?.history ?? [];
        let cupWindow:CupWindowMemory<Packet> = prior?.cupWindow ?? {drinking:[],departure:[]};
        const packets: Packet[] = [];
        for (const frame of block.frames) {
          const offsetMs = Math.round(frame.ptsMs - firstPts);
          const required = forced.has(frame.index);
          if (!required && offsetMs - lastEngine < config.engineMs) continue;
          if (offsetMs <= lastEngine) continue;
          lastEngine = offsetMs;
          const detection = await detector.detect(frame.jpeg);
          assert.ok(detection.width === frame.width && detection.height === frame.height);
          const jpegSha = write(frame.index + ".jpg", frame.jpeg);
          let saved: RecordedSceneFrame = { offsetMs, firstOffsetMs: offsetMs, detection, scene: null, model: vlm.model };
          const sees = required || offsetMs - lastScene >= vlmStepMs(config);
          const p: Packet = { index: frame.index, width: frame.width, height: frame.height, offsetMs, jpegSha, dataSha: "", scene: sees };
          if (sees) {
            const count = config.vlmWindowFrames ?? 5;
            history = [...history.filter(h => offsetMs - h.offsetMs <= count * vlmStepMs(config)), p].slice(-count);
            const shown = extendCupWindow(p, history, cupWindow);
            const input: EngineFrame[] = shown.map(h => ({ id: "source-" + h.index, capturedAtMs: h.offsetMs, latestAtMs: h.offsetMs,
              width: h.width, height: h.height, jpeg: h === p ? frame.jpeg : checked(join(dir, h.index + ".jpg"), h.jpegSha),
              sha256: h.jpegSha, eye: null, view: null }));
            const dets = detection.detections.filter(accepts).map((d, i) => ({ id: "d" + (i+1), class: d.label, box: d.box, score: d.score, foot: d.foot }));
            const response = await analyzeScene(vlm, input, dets, undefined, undefined, history[0].offsetMs);
            assert.ok(response.scene, "원본 프레임 " + frame.index + " 장면 분석 실패: " + (response.error ?? "no response"));
            saved = { ...saved, firstOffsetMs: history[0].offsetMs, scene: response.scene, model: response.model,
              sceneInputs: input.map(f => ({ offsetMs: f.capturedAtMs, jpegSha: f.sha256 })) };
            const h=response.scene.household;
            const motion=h?.cup_motion;
            cupWindow=rememberCupWindow(cupWindow,p,{
              drinking:!!h?.cup_drinking, supportedWithPerson:!!h?.cup_on_dining_table && h.people.length===1,
              departure:motion?.action==="leave", reuse:!!motion && motion.action!=="leave", pouring:!!h?.cup_pouring,
              departureSip:motion?.action==="leave" ? shown.find(p=>p.offsetMs===motion.drinking_ms) : undefined,
              carrying:h?.cup_handling?.by==="camera_holder" && h.cup_handling.action==="carry",
            });
            lastScene = offsetMs;
          }
          p.dataSha = write(frame.index + ".json", Buffer.from(JSON.stringify(saved)));
          packets.push(p);
        }
        return { packets, history, cupWindow, firstPts, lastEngine, lastScene } satisfies Batch;
      },
    });
  } finally { await detector.close?.(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { file: { type: "string" }, root: { type: "string" }, reviewed: { type: "string" }, sequence: { type: "string" }, "tv-sequence": { type: "string" } } });
  assert.ok(values.file && values.root, "--file <원본> --root <캐시 폴더> [--reviewed <전체 판독> [--sequence <컵 판독>] [--tv-sequence <TV 판독>]]");
  console.log(JSON.stringify(await prepareProductionScenes(values.file, values.root, process.env, values.reviewed, values.sequence, values["tv-sequence"])));
}

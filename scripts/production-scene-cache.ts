import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { EngineFrame } from "../src/contract/observe.js";
import { createInference } from "../src/infer/inference.js";
import { createDetector, loadDetectorConfig, loadObserveConfig, vlmStepMs } from "../src/observe/pipeline.js";
import type { RecordedSceneFrame, RecordingSceneSource } from "../src/observe/recorded-scenes.js";
import { askSceneGraph } from "../src/observe/scene.js";
import { FrameRing } from "../src/observe/ring.js";
import { readRegisteredPanels } from "./registered-panels.js";
import { accepts, activeClearedCup, clearedCupLine, nextClearedCup, SceneGraphReader, withClearedPhoto, type ClearedCupState } from "../src/world/index.js";
import { footageCheckpointPath, readFootageCoverage, readFootageResults, runFootageBatches } from "./footage-batches.js";
import { loadFootageAnalysis } from "./footage-fsm.js";
import { readFootageSequence } from "./footage-sequence.js";
import { readTvSequence } from "./footage-tv-sequence.js";

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
async function fileSha(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}

const moduleHash = (path: string) => sha(readFileSync(new URL(path, import.meta.url)));
function endpointIdentity(baseUrl: string) {
  const url = new URL(baseUrl);
  return sha(url.origin + url.pathname);
}

async function detectorFingerprint(env: NodeJS.ProcessEnv) {
  const config = loadDetectorConfig(env);
  if (config.kind === "local") {
    const modelFiles = await Promise.all([config.spec.modelPath, config.spec.posePath].map(p => p && existsSync(p) ? fileSha(p) : null));
    return { kind: config.kind, spec: config.spec, modelFiles };
  }
  const { baseUrl, model, poseModel, poseEvery, timeoutMs } = config.options;
  const revision = env.PERCEPTION_CACHE_REVISION?.trim();
  return {
    kind: config.kind, endpoint: endpointIdentity(baseUrl), model, poseModel, poseEvery, timeoutMs,
    adapter: moduleHash("../src/observe/remote-detector.ts"),
    ...(revision ? { revision } : { run: randomUUID() }),
  };
}

interface Packet {
  index: number; offsetMs: number; width: number; height: number;
  jpegSha: string; dataSha: string; scene: boolean;
}
interface Batch { packets: Packet[]; firstPts: number; lastEngine: number; lastScene: number }
function checked(path: string, digest: string) {
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), digest, "원본 촬영 캐시 파일이 바뀌었습니다.");
  return bytes;
}

/** Only committed complete caches for a SHA-addressed film can serve the recording phone. */
export class ProductionSceneCache implements RecordingSceneSource {
  private readonly loaded = new Map<string, Map<number, Packet>>();
  private readonly received = new Map<string, number[]>();
  private readonly panelAt?: ReturnType<typeof readRegisteredPanels>;
  constructor(private readonly root: string, registration?: {file:string;home:string;viewerFile?:string;remoteFile?:string;vacancyFile?:string}) {
    if (registration) this.panelAt=readRegisteredPanels(registration.file,registration.home,registration.viewerFile,registration.remoteFile,registration.vacancyFile);
  }
  private directory(clip: string) { return join(this.root, clip.slice(0, -4)); }
  has(clip: string) {
    return /^[a-f0-9]{64}\.mp4$/.test(clip) && existsSync(footageCheckpointPath(this.directory(clip)));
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
    if (result.sceneInputs !== undefined) {
      const inputs = result.sceneInputs;
      assert.ok(result.graph && Array.isArray(inputs) && inputs.at(-1)?.offsetMs === offsetMs);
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
  const detectorProfile = await detectorFingerprint(env);
  const { vlm, endpoints } = createInference(env);
  const profile = "production-scene-" + sha(JSON.stringify({ sourceCode: moduleHash("./production-scene-cache.ts"),
    ring: moduleHash("../src/observe/ring.ts"), reader: moduleHash("../src/world/state/scene-graph.ts"), cleared: moduleHash("../src/world/state/cleared-cup.ts"),
    vocab: moduleHash("../src/world/vocab.ts"), sceneCode: moduleHash("../src/observe/scene.ts"),
    detectorCode: moduleHash("../src/observe/detector.ts"), mask: moduleHash("../src/shared/mask.ts"),
    config, detectorProfile, reviewProfile, sequenceProfile, tvEvidence, model: vlm.model,
    endpoint: endpointIdentity(endpoints.vlm.baseUrl), settings: endpoints.vlm.extraBody }));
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
  // The same photo window (FrameRing), question (askSceneGraph), reader and cleared-cup memory as the live pipeline (src/observe/pipeline.ts analyzeWindow).
  const ring = new FrameRing(config.keepMs);
  const reader = new SceneGraphReader();
  const carried = new Set<number>(), atSink = new Set<number>();
  let cleared: ClearedCupState = { tableAt: null, cleared: null };
  let clearedPhoto: EngineFrame | null = null;
  let fresh = true;
  // Resuming a partly made cache: replay the saved answers in order so the photo window, reader and cleared-cup memory are as they were.
  const replay = () => {
    for (const block of readFootageResults(output)) for (const saved of (block.result as Batch).packets) {
      const answer: RecordedSceneFrame = JSON.parse(checked(join(dir, saved.index + ".json"), saved.dataSha).toString());
      const jpeg = checked(join(dir, saved.index + ".jpg"), saved.jpegSha);
      const engine: EngineFrame = { id: "source-" + saved.index, capturedAtMs: saved.offsetMs, latestAtMs: saved.offsetMs, width: saved.width, height: saved.height,
        jpeg, sha256: saved.jpegSha, eye: null, view: null, vlm: saved.scene };
      ring.push(engine, { stream: digest, offsetMs: saved.offsetMs, indexedFrame: true });
      if (answer.detection.detections.some(d => d.label === "person") && answer.detection.detections.some(d => d.label === "sink")) atSink.add(saved.offsetMs);
      if (!answer.graph) continue;
      const dets = answer.detection.detections.filter(accepts).map((d, i) => ({ id: "d" + (i+1), class: d.label, box: d.box }));
      const remembered = activeClearedCup(cleared, saved.offsetMs);
      const scene = reader.read({ frameId: engine.id, at: saved.offsetMs, width: saved.width, height: saved.height, dets, graph: answer.graph, memory: !!remembered });
      if (scene.household?.cup_handling?.action === "carry") carried.add(saved.offsetMs);
      cleared = nextClearedCup(cleared, scene, saved.offsetMs);
    }
  };
  try {
    return await runFootageBatches({ file, output, profile, sourceRef: digest, batchSize: 36, overlap: 0, width: 480,
      analyze: async (block, previous) => {
        const prior = previous as Batch | undefined;
        if (prior && fresh) replay();
        fresh = false;
        const firstPts = prior?.firstPts ?? block.frames[0].ptsMs;
        let lastEngine = prior?.lastEngine ?? -Infinity, lastScene = prior?.lastScene ?? -Infinity;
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
          let saved: RecordedSceneFrame = { offsetMs, firstOffsetMs: offsetMs, detection, graph: null, model: vlm.model };
          const sees = required || offsetMs - lastScene >= vlmStepMs(config);
          const p: Packet = { index: frame.index, width: frame.width, height: frame.height, offsetMs, jpegSha, dataSha: "", scene: sees };
          const engine: EngineFrame = { id: "source-" + frame.index, capturedAtMs: offsetMs, latestAtMs: offsetMs, width: frame.width, height: frame.height,
            jpeg: frame.jpeg, sha256: jpegSha, eye: null, view: null, vlm: sees };
          ring.push(engine, { stream: digest, offsetMs, indexedFrame: true });
          if (detection.detections.some(d => d.label === "person") && detection.detections.some(d => d.label === "sink")) atSink.add(offsetMs);
          if (sees) {
            const count = config.vlmWindowFrames ?? 5;
            const frames = ring.window(engine, count, count * vlmStepMs(config), { carried: f => carried.has(f.capturedAtMs), atSink: f => atSink.has(f.capturedAtMs) });
            const remembered = activeClearedCup(cleared, offsetMs);
            if (!remembered) clearedPhoto = null;
            else if (clearedPhoto?.capturedAtMs !== remembered.since_ms) clearedPhoto = ring.frames().find(x => x.capturedAtMs === remembered.since_ms) ?? null;
            const photo = remembered && clearedPhoto && clearedPhoto.capturedAtMs < offsetMs ? clearedPhoto : undefined;
            const memory = remembered ? clearedCupLine(remembered, offsetMs, !!photo) : undefined;
            const asked = withClearedPhoto(frames, photo, x => x.capturedAtMs);
            const dets = detection.detections.filter(accepts).map((d, i) => ({ id: "d" + (i+1), class: d.label, box: d.box, score: d.score, foot: d.foot }));
            const started = Date.now();
            const response = await askSceneGraph(vlm, asked, dets, undefined, undefined, memory);
            assert.ok(response.graph, "원본 프레임 " + frame.index + " 장면 분석 실패: " + (response.error ?? "no response"));
            saved = { ...saved, firstOffsetMs: frames[0]!.capturedAtMs, graph: response.graph, model: response.model, latencyMs: Date.now() - started,
              sceneInputs: asked.map(f => ({ offsetMs: f.capturedAtMs, jpegSha: f.sha256 })) };
            const scene = reader.read({ frameId: engine.id, at: offsetMs, width: frame.width, height: frame.height, dets, graph: response.graph, memory: !!remembered });
            if (scene.household?.cup_handling?.action === "carry") carried.add(offsetMs);
            cleared = nextClearedCup(cleared, scene, offsetMs);
            lastScene = offsetMs;
          }
          p.dataSha = write(frame.index + ".json", Buffer.from(JSON.stringify(saved)));
          packets.push(p);
        }
        return { packets, firstPts, lastEngine, lastScene } satisfies Batch;
      },
    });
  } finally { await detector.close?.(); }
}

type SavedInputs = { offsetMs: number; sceneInputs?: { offsetMs: number; jpegSha: string }[];
  inference?: { images?: { index?: number; offsetMs: number; jpegSha: string }[] } };

/** The saved packets a stored scene answer was given, from its scene inputs or an inference receipt. */
export function primarySceneInputs<T extends { offsetMs: number; jpegSha: string }>(primary: SavedInputs, packetAt: (offsetMs: number) => T | undefined): T[] {
  const listed = primary.sceneInputs ?? primary.inference?.images ?? [];
  let previous = -1;
  return listed.map(item => {
    const packet = packetAt(item.offsetMs);
    assert.ok(packet && packet.jpegSha === item.jpegSha && item.offsetMs > previous && item.offsetMs <= primary.offsetMs,
      "장면 답의 원본 사진 시각 또는 SHA가 저장한 사진과 다릅니다.");
    previous = item.offsetMs;
    return packet;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { file: { type: "string" }, root: { type: "string" }, reviewed: { type: "string" }, sequence: { type: "string" }, "tv-sequence": { type: "string" } } });
  assert.ok(values.file && values.root, "--file <원본> --root <캐시 폴더> [--reviewed <전체 판독> [--sequence <컵 판독>] [--tv-sequence <TV 판독>]]");
  console.log(JSON.stringify(await prepareProductionScenes(values.file, values.root, process.env, values.reviewed, values.sequence, values["tv-sequence"])));
}

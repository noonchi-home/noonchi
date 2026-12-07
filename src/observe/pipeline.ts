// 관찰 흐름(BRAIN=1): 엔진 프레임 → 고리(중복 버림) → YOLO 감지·관절(워커, 상한 있는 대기열에서 하나씩, 관절은 사람이 보일 때만) → VLM(동시 요청) → World State → /events.
// VLM은 엔진 프레임마다 한 번, 그 프레임과 앞선 프레임을 창 크기(VLM_WINDOW_FRAMES, 기본 1장. 5장이면 2초 간격에 10초)까지 오래된 것부터 받는다.
// 프레임마다 observe 기록이 반드시 남는다: 대기열이 차면 YOLO·VLM 분석 없음, 감지 실패면 YOLO 분석 없음(VLM은 그대로 분석),
// 고리 범위(keepMs)보다 앞서 찍힌 늦은 프레임은 분석하지 않고 YOLO·VLM 분석 없음(stale). 늦은 프레임은 World State·눈 자세에 넣지 않는다.
// World State에는 바로 넣지 않는다: 넣을 것은 WorldPort(인식 노드, src/observe/node.ts)로 /perception/scene에 차례대로 낸다(사진 없음).
// YOLO가 World State를 바꾸는 입력(eye·frame·yolo_missing·closer_merge)은 그 토픽의 임시 갈래다(VLM 전용으로 바뀔 자리). 감지 번호 짝은 집 상태 노드가 갖는다.
// 분석한 사진은 메모리 고리에만 있다. 디스크에 쓰지 않는다. DATASET_COLLECT=1이면 dataset(시험 자료 저장, src/brain/history/retention.ts)이 고리에 넣은 프레임을 받는다.
// 가까이 보기(closer): 고리의 새 프레임 최대 5장마다 대상 자리를 그 프레임 카메라로 찍어 절반 크기로 잘라 2배로 키우고 같은 감지기로 본다.
// 잘라 본 결과는 보통 프레임처럼 넣지 않고 closer_merge로 한 번에 합친다. 물건 감지가 있는 가장 새 장(없으면 가장 새 장) 하나만
// VLM 풀의 가까이 보기 자리로 혼자 보내고 그 답은 closer_scene으로 넣는다(그때도 사진이 끊김 범위 안일 때만). 3장이 안 된 새 물건 후보는 그 답이 사실을 답할 때만 만든다.
// VLM 무조건 우선(src/world/merge.ts): 집 상태 노드는 합치기를 VLM 답까지 미루고(defer), VLM 답이 YOLO 묶음과 VLM 물건 상자(objects)로 무엇을 넣을지 정한다.
// 찾은 물건 id는 VLM 합치기 뒤 집 상태 노드의 답(/world/closer)으로 받는다. found는 YOLO 감지와 VLM 물건(via vlm) 둘 다 싣는다. VLM 답이 없으면 YOLO만으로 넣는다(closer_end).
// 가까이 보기 VLM은 closerVlm(VLM_CLOSER_MODEL, 같은 주소에 모델 이름만 다름, 없으면 보통 프레임과 같은 VLM)이다.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BrainLog, CloserFound, CloserMiss, CloserResult, CloserVlm, EyePose, Plan2, SeenEvent, TopFrame } from "../contract/events.js";
import type { SceneInput, WorldObject, WorldView, YoloMissing } from "../contract/world.js";
import { DETECTOR_MODEL, MODELS_DIR, POSE_MODEL, PROVIDERS, WorkerDetector, type DetectResult, type Detector, type DetectorSpec, type Provider } from "./detector.js";
import { createRemoteDetector } from "./remote-detector.js";
import type { Detection, Pose, CameraView, EngineFrame, FrameMeta, SceneGraph, SceneObservation } from "../contract/observe.js";
import { sameDrinkware } from "../world/vocab.js";
import { hasPrice } from "../infer/cost.js";
import { vlmTimeoutMs } from "../infer/endpoints.js";
import { loadPerceptionMode, perceptionBaseUrl, type PerceptionMode } from "../infer/perception.js";
import { createInference } from "../infer/inference.js";
import { rawLog, type VlmClient } from "../infer/vlm.js";
import type { TraceOutput, TracePort } from "../contract/trace.js";
import { measuredTrace } from "../shared/trace.js";
import type { FrameHeader, EyeEvent } from "../phone/index.js";
import { OBJECT_NAME, YOLO_TEXT } from "../world/labels.js";
import { activeClearedCup, boxShape, clearedCupLine, cupInside, inView, pixelOf, relationText, SceneGraphReader, topBox, topPairOf, topView, withClearedPhoto } from "../world/index.js";
import { CHANGE_TEXT } from "../world/labels.js";
import { CLOSER_NEW_FRAMES, accepts, closerObject, type CloserPass } from "../world/index.js";
import { cropBox, cropJpeg, LOOK_MARGIN, onCropEdge, toFrameBox, toFrameDetection, type Box, type LookSpot } from "./crop.js";
import { captureTime, FrameRing, sha256 } from "./ring.js";
import { askKeywordScene, askSceneGraph, CLOSER_NOTE, TOP_NOTE, type SceneDetection } from "./scene.js";
import { topDropOf } from "./top.js";
import { VlmPool, type VlmResult } from "./vlm-pool.js";
import type { RecordedSceneFrame, RecordingSceneSource } from "./recorded-scenes.js";

type Env = Record<string, string | undefined>;

export interface ObserveConfig {
  /** 엔진 프레임 간격(ms). 폰 서버가 상태 메시지로 폰에 알린다. 모든 엔진 프레임에 YOLO를 돌린다. */
  engineMs: number;
  /** VLM 프레임 간격(ms): 앞 VLM 프레임보다 이만큼 뒤에 찍힌 엔진 프레임만 VLM·기록·가까이 보기에 쓴다. 없으면 모든 엔진 프레임이 VLM 프레임이다. */
  vlmMs?: number;
  vlmMaxInflight: number;
  vlmTimeoutMs: number;
  /** YOLO 대기열 상한. 차면 그 프레임은 YOLO·VLM 분석 없음. */
  detectQueueMax: number;
  /** 메모리 고리 길이(ms). */
  keepMs: number;
  /** 장면 창의 기준 사진 수(현재 포함, 기본 VLM_WINDOW_DEFAULT). 컵을 개수대에 놓는 구간은 창 안의 중간 사진을 최대 3장 더 보낸다. */
  vlmWindowFrames?: number;
  /** 시작 로그에 남길 설정 경고(옛 뜻으로 읽은 값). 시험이 손으로 만든 설정에는 없다. */
  warnings?: string[];
  /** VLM_FACTS_ONLY=1(키워드 실험 모드): VLM에 사진 한 장의 장면그래프만 묻는다(하는 일·순간 동작 빼고 사람이 서 있는 곳·사람 → 물건 관계 더함, src/observe/scene.ts). 기본은 꺼짐. */
  keyword?: boolean;
}

/** VLM 창 기본 크기: 사진 1장. 2초마다 5장을 보내면 35B-A3B 답이 2초 안에 안 와 요청이 쌓인다.
 *  1장이면 앞 사진으로 같은 물건인지 가리는 것과 컵을 개수대에 놓는 구간의 중간 사진 더하기(src/observe/ring.ts window)는 하지 않는다. */
export const VLM_WINDOW_DEFAULT = 1;
const VLM_WINDOW_MAX = 10;

const int = (env: Env, key: string, d: number, min: number) => {
  const raw = env[key]?.trim();
  if (!raw) return d;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min) throw new Error(`${key}=${raw}: ${min} 이상의 숫자여야 합니다`);
  return Math.floor(v);
};

/** ENGINE_FRAME_MS(기본 100, 50 이상), VLM_FRAME_MS(기본 2000, ENGINE_FRAME_MS 이상. ENGINE_FRAME_MS가 더 크면 그 값),
 *  VLM_MAX_INFLIGHT(4), VLM_TIMEOUT_MS(10000), DETECT_QUEUE_MAX(8), VLM_WINDOW_FRAMES(1, 1~10).
 *  고리는 20초, 창 시간(창 크기 × VLM 프레임 간격)이 더 길면 창 시간. 틀린 값이면 시작을 막는다. */
export function loadObserveConfig(env: Env): ObserveConfig {
  const given = int(env, "ENGINE_FRAME_MS", 100, 50);
  // 옛 .env(main 합치기 전)의 ENGINE_FRAME_MS는 VLM 간격이었다: VLM_FRAME_MS 없이 OLD_ENGINE_MS 이상이면 옛 뜻으로 읽는다(YOLO 프레임은 기본 100ms, 미니맵이 2초마다만 움직이지 않게)
  const old = !env.VLM_FRAME_MS?.trim() && given >= OLD_ENGINE_MS;
  const engineMs = old ? 100 : given;
  // VLM_FRAME_MS를 안 주고 엔진 간격만 2초보다 길게 주면 VLM도 그 간격을 따른다
  const vlmMs = env.VLM_FRAME_MS?.trim() ? int(env, "VLM_FRAME_MS", 2000, engineMs) : old ? given : Math.max(2000, engineMs);
  const warnings = old ? [`[경고] ENGINE_FRAME_MS=${given}: 옛 뜻(VLM 간격)으로 읽어요. VLM 간격 ${vlmMs}ms, YOLO 프레임 간격 ${engineMs}ms예요. VLM_FRAME_MS에 옮기고 ENGINE_FRAME_MS는 지우세요`] : [];
  const vlmWindowFrames = int(env, "VLM_WINDOW_FRAMES", VLM_WINDOW_DEFAULT, 1);
  if (vlmWindowFrames > VLM_WINDOW_MAX) throw new Error(`VLM_WINDOW_FRAMES=${env.VLM_WINDOW_FRAMES}: 1~${VLM_WINDOW_MAX}이어야 합니다`);
  return {
    engineMs, vlmMs, vlmMaxInflight: int(env, "VLM_MAX_INFLIGHT", 4, 1), vlmTimeoutMs: vlmTimeoutMs(env),
    detectQueueMax: int(env, "DETECT_QUEUE_MAX", 8, 1), keepMs: Math.max(20_000, vlmWindowFrames * vlmMs), vlmWindowFrames, warnings,
    ...(env.VLM_FACTS_ONLY?.trim() === "1" ? { keyword: true } : {}),
  };
}

/** 이 값(ms) 이상의 ENGINE_FRAME_MS는 VLM_FRAME_MS가 없으면 옛 뜻(VLM 간격)이다. */
export const OLD_ENGINE_MS = 1000;

/** VLM 프레임 간격(없으면 엔진 프레임 간격): VLM 창·가까이 보기 범위가 쓴다. */
export const vlmStepMs = (c: Pick<ObserveConfig, "engineMs" | "vlmMs">): number => c.vlmMs ?? c.engineMs;
/** 감지 대기열에 둘 수 있는 빠른 프레임(VLM 프레임 아님) 수. 넘으면 오래된 빠른 프레임부터 조용히 버린다(최신 우선). */
export const FAST_QUEUE_MAX = 2;

/** 가까이 보기로 잘라 볼 최대 장 수. 최소는 World State가 VLM 확인 없이 새 물건을 만드는 서로 다른 원본 프레임 수(CLOSER_NEW_FRAMES, 3장)다.
 *  잘라 본 사진의 YOLO가 싱크대 안 유리컵을 장마다 절반쯤만 잡으므로 최근 5장 중 3장에서 보이면 새 물건이 된다.
 *  그보다 적게 보여도 VLM에 보낸 장의 그 감지에 VLM이 사실을 답하면 새 물건이 된다(World State CloserPending). */
export const CLOSER_FRAMES = 5;
/** 가까이 보기 촬영 범위와 끊김 검사의 가장 짧은 값(ms). */
export const CLOSER_FRESH_MS = 3000;
/** 실행 추적이 가까이 보는 차례(찾기 비추기·가까이 보기, 내용물 보류 잘라 보기·위에서 보기)인 동안의 VLM 프레임 간격(ms). 그 밖에는 VLM_FRAME_MS. */
export const FAST_VLM_MS = 1000;
/** VLM 풀에 따로 둔 가까이 보기 자리 수. */
export const CLOSER_VLM_SLOTS = 1;

/** 연달은 VLM 프레임 n장이 드는 촬영 시각 폭: (장 수 − 1) × 간격 + 간격 절반, CLOSER_FRESH_MS보다 짧지 않게. 간격은 VLM 프레임 간격이다. */
const spanOf = (frames: number, stepMs: number): number => Math.max(CLOSER_FRESH_MS, (frames - 1) * stepMs + stepMs / 2);
/** 가까이 보기에 쓸 VLM 프레임의 촬영 시각 범위(가장 새 VLM 프레임 기준, ms): 연달은 CLOSER_FRAMES장이 드는 만큼(기본 2초 간격이면 9초). */
export const closerSpanMs = (stepMs: number): number => spanOf(CLOSER_FRAMES, stepMs);
/** 폰 끊김 검사(ms): 가장 새 프레임이 지금보다 이만큼 넘게 앞서 찍혔으면 새 프레임이 안 오는 것으로 본다. 연달은 CLOSER_NEW_FRAMES장 기준(기본 2초 간격이면 5초).
 *  촬영 범위(closerSpanMs)와 따로 둔다: 범위처럼 9초로 늘리면 끊긴 지 9초 된 사진과 그보다 9초 앞선 사진까지 「새 사진」으로 쓴다. */
export const closerStaleMs = (stepMs: number): number => spanOf(CLOSER_NEW_FRAMES, stepMs);

/** 위에서 본 장 하나와 그 장의 d1 상자(엔진 프레임 픽셀). */
interface TopShot { frame: EngineFrame; box: Box }

/** 고리 가장 새 프레임의 카메라·촬영 시각·크기(관찰 모드가 대상이 사진 안인지 본다). */
export interface LatestFrame { view: CameraView | null; capturedAtMs: number; width: number; height: number }

/** 관찰 흐름이 World State에 넣고 읽는 길: 인식 노드(src/observe/node.ts)가 /perception/scene·/world/closer·/world/state로 잇는다.
 *  시험은 World State를 바로 부르는 대역(tests/helpers/world-port.ts)을 넘긴다. */
export interface WorldPort {
  /** /perception/scene 입력 하나(VLM 답, YOLO 임시 갈래). 기다리지 않는다. */
  send(i: SceneInput): void;
  /** 가까이 보기 한 번(look)의 VLM 합치기 뒤 최종 id 표. 답이 기한 안에 없으면 "timeout", 인식 노드가 끝나면 "closed". */
  closerIds(look: string): Promise<Map<string, string> | "timeout" | "closed">;
  /** 가장 새 집 상태 보기(아직 없으면 null). */
  view(): WorldView | null;
  /** 가장 새 집 사진(/world/household_photo)의 치운 기억. 장면 질문에 한 줄로 붙인다. */
  clearedCup?(): NonNullable<WorldView["household_photo"]>["cleared_cup"] | null;
  /** 가장 새 집 상태의 사람 since_ms. 읽기 층이 마시는 중을 정하지 않아 쓰지 않는다. */
  personSince?(): number | null;
}

/** 눈 자리만(폰 눈 사건의 추적 상태·시각 칸은 집 상태로 보내지 않는다). */
const eyeOnly = (e: EyePose | null): EyePose | null => (e ? { position: e.position, height_m: e.height_m, yaw_deg: e.yaw_deg, pitch_deg: e.pitch_deg } : null);

/** 사진 없는 프레임(JPEG·해시는 인식 노드 밖으로 나가지 않는다, 눈은 자리만). */
function frameMeta(f: EngineFrame, measured: boolean): FrameMeta {
  const { jpeg: _jpeg, sha256: _sha256, ...meta } = f;
  return { ...meta, eye: eyeOnly(f.eye), fresh_position:measured };
}

const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

const yoloText =(dets: Detection[]) => (dets.length ? dets.map((d) => `${OBJECT_NAME[d.label] ?? d.label} ${d.score.toFixed(2)}`).join(" · ") : YOLO_TEXT.none);

export interface PipelineOptions {
  recordingScenes?: RecordingSceneSource;
  trace?: TracePort;
  config: ObserveConfig;
  perceptionMode?: PerceptionMode;
  /** null이면 감지기 없이 VLM만(모델 파일이 없을 때). */
  detector: Detector | null;
  vlm: VlmClient;
  /** 가까이 보기 VLM(없으면 vlm). 같은 주소에 모델 이름만 다르다(VLM_CLOSER_MODEL, src/infer/inference.ts). */
  closerVlm?: VlmClient;
  world: WorldPort;
  emit: (log: BrainLog) => void;
  /** 감지가 끝난 프레임마다(빠른 프레임 포함) 물체 모양. 대시보드로만 보내고 기록하지 않는다(src/server/home/observe.ts). */
  onSeen?: (e: SeenEvent) => void;
  /** 엔진 프레임이 올 때마다(같은 사진·늦은 프레임 포함). 판단 호출 시점이 관찰이 살아 있는지 본다. */
  onView?: (f: LatestFrame) => void;
  onFrame?: () => void;
  /** 시험 자료 저장(DATASET_COLLECT=1일 때만). 고리에 넣은 프레임마다 부른다. */
  dataset?: (f: EngineFrame) => void;
  needsHouseholdPhoto?: () => boolean;
  localize?: (frame:EngineFrame, header:FrameHeader)=>Promise<import("../contract/observe.js").PhotoFix>;
  /** 집 상태로 보내는 눈 자리(로봇 자리)를 걷기 격자에 맞춘다(src/server/home/walking.ts eyeWalkerOf). 사진 측정 자세 · 카메라는 그대로. */
  walkEye?: (position: Plan2) => Plan2;
  /** 감지가 끝난 프레임(받은 JPEG 그대로)과 감지 결과. 폰 위치 맞추기가 기준점 상자(landmarks)를 쓴다(src/server/home/observe.ts). */
  onDetected?: (jpeg: Buffer, result: DetectResult) => void;
  /** 참인 동안 VLM 프레임 간격을 FAST_VLM_MS(VLM_FRAME_MS가 더 짧으면 그 값)로 줄인다: 실행 추적이 가까이 보는 차례(src/act/track/tracker.ts looking). */
  vlmFast?: () => boolean;
  clock?: { now(): number };
}

export interface PipelineStatus {
  perception_mode: PerceptionMode;
  frames: number;
  duplicates: number;
  detector: string | null;
  /** 관절 모델 이름(없으면 null). */
  pose: string | null;
  /** 감지기의 실행 경로(dml, cpu, remote 또는 감지기 없으면 null). */
  provider: string | null;
  vlm_model: string;
  detected: number;
  detect_ms: number | null;
  /** 관절을 돌린 프레임 수와 평균 시간(ms). 사람이 보인 프레임만 돌린다. */
  posed: number;
  pose_ms: number | null;
  queued: number;
  /** 감지가 밀려 버린 빠른 프레임 수(기록 없음). */
  skipped: number;
  yolo_missing: Record<YoloMissing, number>;
  vlm: ReturnType<VlmPool["stats"]>;
  time_source: "phone" | "received" | null;
  time_err_ms: number | null;
  /** 시험 자료로 쓴 프레임 수와 쓰지 못한 수(DATASET_COLLECT=1이 아니면 null). */
  dataset: { saved: number; failed: number } | null;
  /** 가까이 보기: 해낸 수, 못 한 수(까닭 무엇이든), 그 VLM 비용(달러, vlm.costUsd에도 들어 있다. 가격표에 없는 모델이 답했으면 모름 null), 그 VLM 모델 이름. */
  closer: { looks: number; failed: number; costUsd: number | null; model: string };
}

export class ObservationPipeline {
  private readonly recorded = new WeakMap<EngineFrame, RecordedSceneFrame & {stream:string}>();
  private recordedStream = 0;
  private recordedSource: { connection?: number; clip: string; last: number; captures: Map<number, number> } | undefined;
  private readonly ring: FrameRing;
  private clearedPhoto: EngineFrame | null = null;
  /** 이 연결의 장면 그래프 읽기 층: 실시간 답과 녹화 답이 같은 읽기 층을 지난다. */
  private readonly reader = new SceneGraphReader();
  private readonly photoChecks = new WeakMap<EngineFrame, Promise<void>>();
  private readonly photoPositions = new WeakMap<EngineFrame, [number,number,number]>();
  /** 사진 위치가 AR 자세와 기준 넘게 다른 프레임: 그 사진으로 빈 구역·사람 발자국을 정하지 않는다(구현명세서 6.15). 위치를 모르는 사진은 AR 자세로 본다. */
  private readonly photoConflicts = new WeakSet<EngineFrame>();
  private lastAlignmentCheck = -Infinity;
  private alignedFrame = false;
  private readonly measuredOriginal = new WeakSet<EngineFrame>();
  private readonly pool: VlmPool;
  private readonly clock: { now(): number };
  /** VLM 프레임의 YOLO 감지(번호·종류·상자, 엔진 프레임 픽셀): VLM이 det를 비워 답한 물건을 상자 겹침으로 잇는다(linkDets). */
  private readonly detsOf = new Map<string, SceneDetection[]>();
  private readonly frameBoxes = new WeakMap<EngineFrame, Pick<Detection, "label" | "box">[]>();
  private readonly cupCarried = new WeakSet<EngineFrame>();
  /** 대시보드로 보낸 마지막 seen의 촬영 시각: 그보다 옛 사진의 감지는 보내지 않는다(미니맵이 과거로 돌아가지 않게). */
  private seenAt = Number.NEGATIVE_INFINITY;
  private readonly queue: EngineFrame[] = [];
  private detecting: Promise<void> | null = null;
  private seq = 0;
  private frames = 0;
  private detected = 0;
  private skipped = 0;
  /** 마지막 VLM 프레임의 촬영 시각. */
  private lastVlmAt: number | null = null;
  private readonly yoloMissing: Record<YoloMissing, number> = { cap: 0, error: 0, stale: 0 };
  /** 받은 엔진 프레임의 가장 새 촬영 시각(같은 사진·붙잡은 장면 포함, 넣지 않은 중복도). 입력 끊김 검사(inputCut)가 본다. */
  private lastInputAt: number | null = null;
  private detectMs: number[] = [];
  private poseMs: number[] = [];
  private posed = 0;
  private timeSource: "phone" | "received" | null = null;
  private timeErr: number | null = null;
  private readonly datasetCount = { saved: 0, failed: 0 };
  private closed = false;
  /** 가까이 보기가 도는 중(한 번에 하나: 자르기부터 VLM 답까지). */
  private closing = false;
  private closerSeq = 0;
  /** 위에서 보기로 보낸 잘라 키운 사진의 기록 id(그 VLM 요청은 TOP_NOTE를 단다). */
  private readonly topIds = new Set<string>();
  private readonly closerCount = { looks: 0, failed: 0, costUsd: 0 };
  /** 장면 VLM에 보낸 프레임 id → 함께 보낸 가장 옛 장의 촬영 시각(답이 오면 지운다). */
  private readonly spanOf = new Map<string, number>();
  /** 가까이 보기 VLM 답을 가격표에 없는 모델이 냈다(그 비용은 모름). */
  private closerUnpriced = false;
  private readonly closerVlm: VlmClient;
  private readonly traceRequests = new WeakMap<EngineFrame, string>();

  constructor(private readonly o: PipelineOptions) {
    this.clock = o.clock ?? { now: () => Date.now() };
    this.ring = new FrameRing(o.config.keepMs);
    this.closerVlm = o.closerVlm ?? o.vlm;
    const windowFrames = o.config.vlmWindowFrames ?? VLM_WINDOW_DEFAULT;
    this.pool = new VlmPool({
      maxInflight: o.config.vlmMaxInflight, timeoutMs: o.config.vlmTimeoutMs, closerSlots: CLOSER_VLM_SLOTS,
      // 잘라 키운 사진은 가까이 보기 VLM에 혼자, 그 사진이 장면 일부라는 한 줄과 보낸다
      analyze: (f, d, signal) => f.crop
        ? this.analyzeCloser(f, d, signal)
        : this.analyzeWindow(f, d, signal, windowFrames),
      onResult: (r) => {
        if (this.closed) return;
        const dets = this.detsOf.get(r.frameId) ?? [];
        this.detsOf.delete(r.frameId);
        const f = this.ring.get(r.frameId);
        if (f && r.scene?.household?.cup_handling?.action === "carry") this.cupCarried.add(f);
        // 그 사진을 찍은 때의 카메라·폰 눈(답이 온 때가 아니다)
        // 그 사진의 YOLO 감지(바닥 점 포함): 그 감지와 이어진 VLM 물건은 자리를 감지 바닥 점으로 낸다
        const look = f?.view ? { view: f.view, width: f.width, height: f.height, eye: f.eye ? f.eye.position : null, dets: dets.map(({ id, box, foot }) => ({ id, box, ...(foot ? { foot } : {}) })),
          ...(this.photoPositions.has(f) ? {localized_position:this.photoPositions.get(f)!} : {}),
          fresh: this.measuredOriginal.has(f) && !this.photoConflicts.has(f), person_ids: dets.filter(d => d.class === "person").map(d => d.id) } : undefined;
        const scene = r.scene && f ? linkDets(r.scene, dets, f.width, f.height) : r.scene;
        // 그 답이 본 가장 옛 사진의 촬영 시각(마시기·따르기 사건 구간)
        const fromMs = this.spanOf.get(r.frameId) ?? r.capturedAtMs;
        this.spanOf.delete(r.frameId);
        o.world.send(scene
          ? { kind: "scene", frame_id: r.frameId, observed_ms: r.capturedAtMs, ...(fromMs !== r.capturedAtMs ? { from_ms: fromMs } : {}), scene, ...(look ? { look } : {}) }
          : { kind: "missing", frame_id: r.frameId, observed_ms: r.capturedAtMs, missing: r.missing! });
        o.emit({ type: "observe", at_ms: this.clock.now(), frame_id: r.frameId, captured_at_ms: r.capturedAtMs, yolo: null, vlm: sceneText(r.scene), ...(r.missing ? { vlm_missing: r.missing } : {}), ...(r.scene ? { scene: r.scene, dets: dets.map((d) => ({ id: d.id, class: d.class, box: [...d.box] as [number, number, number, number], score: d.score })), ...(look ? { view: look.view, size: [look.width, look.height] as [number, number] } : {}) } : {}) });
      },
    });
  }

  get config(): ObserveConfig {
    return this.o.config;
  }

  /** 장면 VLM: 그 프레임까지 최근 장들을 보내고, 가장 옛 장의 촬영 시각을 답이 올 때까지 둔다(spanOf). */
  private async analyzeWindow(f: EngineFrame, d: SceneDetection[], signal: AbortSignal, count: number) {
    // 키워드 실험 모드(VLM_FACTS_ONLY=1, 석준 PR #6): 옛 장면 답 꼴로 묻는다(장면 그래프·녹화 장면 그래프·치운 컵 기억 줄 없음)
    if (this.o.config.keyword) {
      const frames = this.ring.window(f, count, count * vlmStepMs(this.o.config));
      this.spanOf.set(f.id, frames[0]?.capturedAtMs ?? f.capturedAtMs);
      const [result] = await Promise.all([measuredTrace(this.o.trace, "vlm", {}, signal,
        () => askKeywordScene(this.o.vlm, frames, d, signal), keywordTrace), this.photoChecks.get(f)]);
      return result;
    }
    const remembered = this.o.world.clearedCup?.();
    const cleared = remembered && activeClearedCup({ tableAt: null, cleared: remembered }, f.capturedAtMs);
    const saved = this.recorded.get(f);
    if (saved?.graph) {
      await this.photoChecks.get(f);
      const source = this.recordedSource;
      const first = source?.captures.get(saved.firstOffsetMs);
      if (first === undefined) throw Error("장면의 앞선 원본 프레임이 폰에 도착하지 않았습니다.");
      if (!source || saved.stream !== source.clip.slice(0,-4) + "-" + this.recordedStream)
        throw Error("장면을 촬영한 원본 연결이 바뀌었습니다.");
      this.spanOf.set(f.id, first);
      const scene = this.readGraph(f, d, saved.graph, !!cleared);
      if (saved.reviewedTvAttention) scene.reviewed_tv_attention = saved.reviewedTvAttention;
      return { scene, costUsd: 0, model: saved.model };
    }
    const frames = this.ring.window(f, count, count * vlmStepMs(this.o.config), {
      carried: frame => this.cupCarried.has(frame),
      atSink: frame => {
        const boxes = this.frameBoxes.get(frame);
        return !!boxes?.some(d => d.label === "person") && boxes.some(d => d.label === "sink");
      },
    });
    this.spanOf.set(f.id, frames[0]?.capturedAtMs ?? f.capturedAtMs);
    // Keep the photo that first showed the cup in the sink while the memory lasts; the ring drops it after keepMs.
    if (!cleared) this.clearedPhoto = null;
    else if (this.clearedPhoto?.capturedAtMs !== cleared.since_ms)
      this.clearedPhoto = this.ring.frames().find(x => x.capturedAtMs === cleared.since_ms) ?? null;
    const photo = cleared && this.clearedPhoto && this.clearedPhoto.capturedAtMs < f.capturedAtMs ? this.clearedPhoto : undefined;
    const memory = cleared ? clearedCupLine(cleared, f.capturedAtMs, !!photo) : undefined;
    const asked = withClearedPhoto(frames, photo, x => x.capturedAtMs);
    const [r] = await Promise.all([measuredTrace(this.o.trace, "vlm", {}, signal,
      () => askSceneGraph(this.o.vlm, asked, d, signal, undefined, memory), (x) => sceneTrace(x.graph, d)), this.photoChecks.get(f)]);
    return { scene: r.graph ? this.readGraph(f, d, r.graph, !!cleared) : null, costUsd: r.costUsd, model: r.model, ...(r.error ? { error: r.error } : {}) };
  }

  /** 장면 그래프 → World State 입력. 같은 읽기 층이 실시간 답과 녹화 답을 읽는다. */
  private readGraph(f: EngineFrame, d: readonly SceneDetection[], graph: SceneGraph, memory: boolean): SceneObservation {
    // 마시는 중은 지금 사람 등장(또는 안 보임)이 시작된 뒤 사진만 근거로 센다: 떠났다 다시 보인 사람에게 앞 등장의 입에 댐을 붙이지 않는다
    return this.reader.read({ frameId: f.id, at: f.capturedAtMs, width: f.width, height: f.height, dets: d, graph, memory });
  }

  private async analyzeCloser(f: EngineFrame, d: SceneDetection[], signal: AbortSignal) {
    if (this.o.config.keyword) {
      const r = await measuredTrace(this.o.trace, "closer_vlm", { request_id: this.traceRequests.get(f) }, signal,
        () => askKeywordScene(this.closerVlm, [f], d, signal, this.topIds.has(f.id) ? TOP_NOTE : CLOSER_NOTE), keywordTrace);
      if (!hasPrice(r.model)) this.closerUnpriced = true;
      return r;
    }
    const r = await measuredTrace(this.o.trace, "closer_vlm", { request_id: this.traceRequests.get(f) }, signal,
      () => askSceneGraph(this.closerVlm, [f], d, signal, this.topIds.has(f.id) ? TOP_NOTE : CLOSER_NOTE), (x) => sceneTrace(x.graph, d));
    if (!hasPrice(r.model)) this.closerUnpriced = true;
    // 가까이 본 사진은 그 한 장만 읽는다(흐름 규칙 없음)
    const scene = r.graph ? new SceneGraphReader().read({ frameId: f.id, at: f.capturedAtMs, width: f.width, height: f.height, dets: d, graph: r.graph }) : null;
    return { scene, costUsd: r.costUsd, model: r.model, ...(r.error ? { error: r.error } : {}) };
  }

  onEngine(jpeg: Buffer, header: FrameHeader, eye: EyeEvent | null, view: CameraView | null, receivedAtMs: number, connection?: number): void {
    if (this.closed) return;
    this.o.onFrame?.();
    const t = captureTime({ receivedAtMs, capturedAt: header.captured_at, timeErrMs: header.time_err_ms });
    this.timeSource = t.source;
    this.timeErr = t.source === "phone" ? header.time_err_ms ?? null : null;
    this.lastInputAt = Math.max(this.lastInputAt ?? Number.NEGATIVE_INFINITY, t.atMs);
    const frame: EngineFrame = { id: `e${++this.seq}`, capturedAtMs: t.atMs, latestAtMs: t.latestMs, jpeg, sha256: sha256(jpeg), width: header.width, height: header.height, eye, view, vlm: false };
    const media = header.media;
    const source = this.o.recordingScenes;
    if (media && source?.has(media.clip)) {
      let saved: RecordedSceneFrame | undefined;
      try { saved = source.match(media.clip, media.offsetMs, frame.sha256); } catch { saved = undefined; }
      if (!saved || saved.detection.width !== frame.width || saved.detection.height !== frame.height) {
        this.missBoth(frame, "stale");
        return;
      }
      if (!this.recordedSource || this.recordedSource.connection !== connection || this.recordedSource.clip !== media.clip ||
          media.offsetMs < this.recordedSource.last) {
        this.recordedStream++;
        this.recordedSource = { connection, clip: media.clip, last: -1, captures: new Map() };
      }
      this.recordedSource.captures.set(media.offsetMs, t.atMs);
      this.recordedSource.last = media.offsetMs;
      this.recorded.set(frame, {...saved,stream:media.clip.slice(0,-4)+"-"+this.recordedStream});
    }
    // 붙잡은 장면(held)은 같은 사진이어도 VLM 차례(앞 VLM 프레임 + 간격)가 되면 바로 새 관찰로 넣는다: 붙잡는 동안 VLM은 영상이 돌 때와 같은 간격·박자로 부른다
    // (마지막 재생 프레임에서 간격을 세면 조각이 끝난 뒤 첫 VLM이 간격 하나만큼 늦는다, pfsm9 머그 3.8초 빈틈). 간격이 없으면 기본 간격마다
    // 영상 모드: held
    const gap = this.vlmGap();
    const heldDue = gap !== undefined && this.lastVlmAt !== null && t.atMs - this.lastVlmAt >= gap;
    // 영상 모드: held
    const pushed = this.ring.push(frame, {
      stream: JSON.stringify([connection, header.epoch, header.media?.clip, t.source]),
      offsetMs: header.media?.offsetMs,
      indexedFrame: this.recorded.has(frame),
      ...(header.held ? { resendAfterMs: heldDue ? 0 : gap ?? vlmStepMs(this.o.config) } : {}), // 영상 모드: held
    });
    if (pushed === "duplicate") return;
    this.frames++;
    if (pushed === "stale") {
      this.missBoth(frame, "stale");
      return;
    }
    // VLM 프레임: 앞 VLM 프레임보다 VLM 간격 이상 뒤에 찍힌 프레임(간격이 없으면 모든 프레임). 그 사이는 빠른 프레임이다.
    // 가까이 보는 차례인 동안은 간격이 FAST_VLM_MS다(늘어나는 VLM 호출은 그 차례뿐이다)
    const vlmMs = this.vlmGap();
    if (this.o.onView) this.o.onView({ view: frame.view, capturedAtMs: frame.capturedAtMs, width: frame.width, height: frame.height });
    const saved = this.recorded.get(frame);
    frame.vlm = saved ? saved.graph !== null : vlmMs === undefined || this.lastVlmAt === null || t.atMs - this.lastVlmAt >= vlmMs;
    // 영상 모드: held
    if (!header.held && eye?.tracking === "ok" && !eye.estimated && view &&
        !this.ring.frames().some(other => other !== frame && other.sha256 === frame.sha256)) this.measuredOriginal.add(frame);
    const aligned = !!frame.view;
    // 영상 모드: held
    if (this.o.localize && !header.held && header.tracking !== "limited") {
      const periodic = (aligned && !this.alignedFrame) || frame.capturedAtMs - this.lastAlignmentCheck >= 10_000;
      this.alignedFrame = aligned;
      if (periodic) this.lastAlignmentCheck = frame.capturedAtMs;
      if (periodic || (frame.vlm && this.o.needsHouseholdPhoto?.())) {
        this.photoChecks.set(frame,this.o.localize(frame,header).then(fix=>{
          if(fix.position) this.photoPositions.set(frame,fix.position);
          if(fix.conflict) this.photoConflicts.add(frame);
        }).catch(()=>{}));
      }
    }
    if (frame.vlm) this.lastVlmAt = t.atMs;
    if (this.o.dataset) {
      try {
        this.o.dataset(frame);
        this.datasetCount.saved++;
      } catch {
        this.datasetCount.failed++;
      }
    }
    const sent = eyeOnly(eye);
    this.o.world.send({ kind: "eye", eye: sent && this.o.walkEye ? { ...sent, position: this.o.walkEye(sent.position) } : sent, at_ms: t.atMs });
    if (saved) {
      this.applyDetection(frame,saved.detection);
      return;
    }
    if (!this.o.detector) {
      if (frame.vlm) this.analyze(frame, undefined);
      return;
    }
    if (!this.enqueue(frame)) return;
    if (!this.detecting) this.detecting = this.drain().finally(() => { this.detecting = null; });
  }

  /** 감지 대기열에 넣는다(최신 우선). 빠른 프레임은 FAST_QUEUE_MAX장까지만 두고 넘치면 오래된 빠른 프레임을 기록 없이 버린다.
   *  VLM 프레임은 버리지 않는다: 대기열이 찼으면 기다리는 빠른 프레임 하나를 버려 자리를 내고, 그런 프레임도 없으면 YOLO·VLM 분석 없음(cap)으로 남기고 false. */
  private enqueue(frame: EngineFrame): boolean {
    const dropFast = (): boolean => {
      const i = this.queue.findIndex((f) => !f.vlm);
      if (i < 0) return false;
      this.queue.splice(i, 1);
      this.skipped++;
      return true;
    };
    if (frame.vlm) {
      if (this.queue.length >= this.o.config.detectQueueMax && !dropFast()) {
        this.missBoth(frame, "cap");
        return false;
      }
      // VLM 프레임은 빠른 프레임 앞(앞선 VLM 프레임 뒤)에 선다: VLM은 이 프레임의 YOLO 감지를 받아 보내므로, 빠른 프레임을 기다리면
      // 사진 → VLM 보냄이 앞 장 수 × YOLO 한 장(0.15~0.22초)만큼 늦는다
      const at = this.queue.findIndex((f) => !f.vlm);
      this.queue.splice(at < 0 ? this.queue.length : at, 0, frame);
      return true;
    }
    this.queue.push(frame);
    while (this.queue.filter((f) => !f.vlm).length > FAST_QUEUE_MAX) dropFast();
    return true;
  }

  /** 대기열이 찬 프레임(cap)·늦게 온 프레임(stale): YOLO·VLM 둘 다 분석하지 못한 것으로 남긴다. */
  private missBoth(frame: EngineFrame, why: "cap" | "stale"): void {
    this.yoloMissing[why]++;
    this.o.emit({ type: "observe", at_ms: this.clock.now(), frame_id: frame.id, captured_at_ms: frame.capturedAtMs, yolo: null, yolo_missing: why, vlm: null, vlm_missing: why });
    this.o.world.send({ kind: "yolo_missing", frame_id: frame.id, observed_ms: frame.capturedAtMs, yolo: why, vlm: why });
  }

  /** YOLO 결과(실패면 null, 감지기가 없으면 undefined)를 World State에 넣는다. 감지가 된 프레임마다 물체 모양(seen)을 대시보드로 보낸다.
   *  VLM 프레임이면 observe 기록을 남기고 같은 프레임을 VLM에 보낸다. 빠른 프레임은 World State의 자리·보임만 고치고 기록·VLM 없이 끝난다(감지 실패는 셈만).
   *  World State가 받지 않는 낮은 신뢰도 감지는 모양·YOLO 글·VLM 감지 목록에서 뺀다: 화면·VLM·World State가 같은 감지를 본다.
   *  관절(poses)은 World State만 받는다(자세·손에 듦 사실). */
  private analyze(frame: EngineFrame, raw: Detection[] | null | undefined, poses?: Pose[]): void {
    const dets = raw && raw.filter((d) => accepts(d));
    if (dets && frame.capturedAtMs >= this.seenAt) {
      this.seenAt = frame.capturedAtMs;
      this.o.onSeen?.({
        type: "seen", at_ms: this.clock.now(), frame_id: frame.id, captured_at_ms: frame.capturedAtMs, frame: { width: frame.width, height: frame.height },
        shapes: dets.map(({ label, score, mask }) => ({ label, score, mask })),
      });
    }
    const original = this.recorded.get(frame);
    const position=original?.viewingPosition;
    const source=this.recordedSource;
    const anchor=position && original?.stream===source?.clip.slice(0,-4)+"-"+this.recordedStream ? source?.captures.get(position.anchorOffsetMs) : undefined;
    const send = (d: Detection[]) => this.o.world.send({ kind: "frame", frame: { ...frameMeta(frame, this.measuredOriginal.has(frame)),
      ...(original ? {verified_source_image:original.stream, registered_panel:original.registeredPanel} : {}),
      ...(position && original && anchor!==undefined ? {viewing_position:{device:position.device,reading:position.reading,anchor_ms:anchor,offset_ms:original.offsetMs}} : {}) }, dets: d, ...(poses ? { poses } : {}) });
    if (!frame.vlm) {
      if (dets) send(dets);
      else if (dets === null) this.yoloMissing.error++;
      return;
    }
    const base = { type: "observe" as const, frame_id: frame.id, captured_at_ms: frame.capturedAtMs, vlm: null };
    if (dets === undefined) {
      this.o.emit({ ...base, at_ms: this.clock.now(), yolo: YOLO_TEXT.noDetector });
    } else if (dets) {
      send(dets);
      this.o.emit({ ...base, at_ms: this.clock.now(), yolo: yoloText(dets) });
    } else {
      this.yoloMissing.error++;
      this.o.emit({ ...base, at_ms: this.clock.now(), yolo: null, yolo_missing: "error" });
      this.o.world.send({ kind: "yolo_missing", frame_id: frame.id, observed_ms: frame.capturedAtMs, yolo: "error" });
    }
    const sceneDets: SceneDetection[] = (dets ?? []).map((d, i) => ({ id: `d${i + 1}`, class: d.label, box: d.box, score: d.score, foot: d.foot }));
    this.frameBoxes.set(frame, (dets ?? []).map(({ label, box }) => ({ label, box })));
    this.detsOf.set(frame.id, sceneDets);
    if (!dets) this.measuredOriginal.delete(frame);
    this.pool.submit(frame, sceneDets); // 상한을 넘으면 풀이 VLM 분석 없음(cap)을 onResult로 낸다
  }

  private async drain(): Promise<void> {
    while (this.queue.length && !this.closed) {
      const frame = this.queue.shift()!;
      let result:DetectResult | null;
      try {
        const startedAt = Date.now();
        result = await this.o.detector!.detect(frame.jpeg);
        rawLog({ kind: "yolo", capturedAtMs: frame.capturedAtMs, startedAt, ms: result.ms, poseMs: result.poseMs, totalMs: Date.now() - startedAt, queued: this.queue.length });
      } catch {
        result = null;
      }
      this.applyDetection(frame,result);
    }
  }

  private applyDetection(frame:EngineFrame, result:DetectResult | null):void {
    if(this.closed)return;
    if(result){
      this.detected++;
      this.detectMs = [...this.detectMs.slice(-49), result.ms];
      if(result.poseMs !== undefined) {
        this.posed++;
        this.poseMs = [...this.poseMs.slice(-49), result.poseMs];
      }
      try { this.o.onDetected?.(frame.jpeg,result); } catch { /* A localization failure does not discard the detection. */ }
    }
    this.analyze(frame, result?.detections ?? null, result?.poses);
  }

  status(): PipelineStatus {
    return {
      perception_mode: this.o.perceptionMode ?? "legacy",
      frames: this.frames, duplicates: this.ring.dropped, detector: this.o.detector?.name ?? null, pose: this.o.detector?.pose ?? null, provider: this.o.detector?.provider ?? null, vlm_model: this.o.vlm.model,
      detected: this.detected, detect_ms: mean(this.detectMs), posed: this.posed, pose_ms: mean(this.poseMs),
      queued: this.queue.length, skipped: this.skipped, yolo_missing: { ...this.yoloMissing }, vlm: this.pool.stats(), time_source: this.timeSource, time_err_ms: this.timeErr,
      dataset: this.o.dataset ? { ...this.datasetCount } : null,
      closer: { ...this.closerCount, costUsd: this.closerUnpriced ? null : Math.round(this.closerCount.costUsd * 1e5) / 1e5, model: this.closerVlm.model },
    };
  }

  /** 지금 VLM 프레임 간격(ms, 없으면 모든 프레임): 가까이 보는 차례면 FAST_VLM_MS와 VLM_FRAME_MS 가운데 짧은 것. */
  private vlmGap(): number | undefined {
    const ms = this.o.config.vlmMs;
    return ms !== undefined && this.o.vlmFast?.() ? Math.min(ms, FAST_VLM_MS) : ms;
  }

  /** 고리 가장 새 프레임(없으면 null). */
  latest(): LatestFrame | null {
    const f = this.ring.frames().at(-1);
    return f ? { view: f.view, capturedAtMs: f.capturedAtMs, width: f.width, height: f.height } : null;
  }

  /** 가까이 보기 한 번. 한 번에 하나만 돈다(다른 가까이 보기가 돌거나 VLM 가까이 보기 자리가 차 있으면 vlm_busy).
   *  고리의 VLM 프레임 가운데 가장 새 VLM 프레임으로부터 closerSpanMs 안에 찍혀 카메라가 있고 spot이 사진 안(LOOK_MARGIN)인 프레임을 최근 것부터 CLOSER_FRAMES장까지 쓴다
   *  (엔진 프레임이 100ms마다 와도 VLM 프레임 간격으로 고른 5장, 9초 폭이다).
   *  서로 다른 프레임이 CLOSER_NEW_FRAMES장보다 적거나, 입력이 끊겼으면(inputCut: 폰이 보낸 가장 새 프레임이 지금보다 closerStaleMs 넘게 앞섬)
   *  자르지 않고 no_fresh_frames.
   *  장마다 spot을 그 프레임 카메라로 찍은 자리를 절반 크기로 잘라 2배로 키워 같은 감지기로 보고, 상자를 엔진 프레임 픽셀로 옮겨 World State에 한 번에 합친다(변화 발행도 한 번).
   *  감지가 끝나면 입력이 끊기지 않았는지 다시 보고, 끊겼으면 합치지 않고 no_fresh_frames.
   *  signal은 자르기 전(장마다)·합치기 바로 전에 보고, 끊겼으면 넣지 않고 aborted(ok 아님). 감지를 합친 뒤에 끊기면(합친 변화로 그 단계가 끝남 등)
   *  VLM을 보내지 않거나 기다리던 HTTP 요청을 끊고 답을 넣지 않으며, 실행한 가까이 보기(ok, vlm aborted)로 돌려준다.
   *  물건 감지(World State closerObject)가 있는 가장 새 장(없으면 가장 새 장) 하나만 VLM 가까이 보기 자리로 보내고 그 답(그 장에서 잡은 물건 사실만)을 넣은 뒤 끝난다.
   *  VLM 답이 왔을 때 입력이 끊겼으면(VLM을 기다리는 사이 폰 끊김) 답을 넣지 않고 ok, vlm no_fresh_frames로 돌려준다. 쓴 장의 나이는 보지 않는다.
   *  3장이 안 된 새 물건 후보는 그 답이 그 감지에 사실을 하나 이상 답하고 가림은 답하지 않을 때 만들고 그 사실을 넣는다. VLM 답이 없거나 넣지 않으면 만들지 않는다.
   *  결과의 frame_id·captured_at_ms·crop·found는 그 장 기준이고 frames는 잘라 본 장 수다. */
  async closer(spot: LookSpot, signal?: AbortSignal, sinceMs?: number, request?: string): Promise<CloserResult> {
    if (this.closed) return this.closerMiss("closed");
    if (signal?.aborted) return this.closerMiss("aborted");
    const detector = this.o.detector;
    if (!detector) return this.closerMiss("no_detector");
    if (this.closing || !this.pool.closerFree()) return this.closerMiss("vlm_busy");
    const frames = this.closerFrames(spot.position, sinceMs);
    if (!frames.ok) return this.closerMiss(frames.why);
    this.closing = true;
    try {
      return await this.look(spot, frames.picked, detector, signal, request);
    } finally {
      this.closing = false;
    }
  }

  /** 입력 끊김: 폰이 보낸 가장 새 엔진 프레임(같은 사진·붙잡은 장면 held 포함)이 지금보다 closerStaleMs 넘게 앞서 찍혔다.
   *  분석하는 사진의 나이와 따로 본다: 가만히 든 폰·붙잡은 장면은 같은 사진이 이어지므로 그 사진이 지금 장면이다. 옛 사진의 답이 새 판단을 덮지 않는 것은 World State가 촬영 순서로 지킨다. */
  private inputCut(): boolean {
    return this.lastInputAt === null || this.clock.now() - this.lastInputAt > closerStaleMs(vlmStepMs(this.o.config));
  }

  /** 가까이 보기가 그 자리(트윈 [x, 높이, y])를 볼 장을 고른다(closer와 같은 규칙): 입력이 끊기지 않았고(inputCut) 카메라가 있고 그 자리가 사진 안이며,
   *  가장 새 VLM 프레임으로부터 closerSpanMs 안에 찍혀 그 자리가 사진 안(LOOK_MARGIN)인 VLM 프레임을 최근 것부터 CLOSER_FRAMES장까지, 서로 다른 장이 CLOSER_NEW_FRAMES장 이상. */
  private closerFrames(position: [number, number, number], sinceMs?: number): { ok: true; picked: EngineFrame[] } | { ok: false; why: "no_fresh_frames" | "no_view" | "out_of_view" } {
    const ring = this.ring.frames();
    const newest = ring.at(-1);
    const step = vlmStepMs(this.o.config);
    if (!newest || this.inputCut()) return { ok: false, why: "no_fresh_frames" };
    if (!newest.view) return { ok: false, why: "no_view" };
    if (!inView(newest.view, position, LOOK_MARGIN)) return { ok: false, why: "out_of_view" };
    const span = closerSpanMs(step);
    const slow = ring.filter((f) => f.vlm !== false);
    const newestSlow = slow.at(-1)?.capturedAtMs ?? newest.capturedAtMs;
    const picked = slow.filter((f) => f.view && newestSlow - f.capturedAtMs <= span && inView(f.view, position, LOOK_MARGIN) && (sinceMs === undefined || f.capturedAtMs >= sinceMs)).slice(-CLOSER_FRAMES);
    // 비추기 뒤(sinceMs) 가까이 보기는 그 뒤 사진 1장이면 된다(VLM이 정한다). 관찰 모드 가까이 보기는 서로 다른 장 CLOSER_NEW_FRAMES장
    if (new Set(picked.map((f) => f.id)).size < (sinceMs === undefined ? CLOSER_NEW_FRAMES : 1)) return { ok: false, why: "no_fresh_frames" };
    return { ok: true, picked };
  }

  /** 찾기의 비추기가 끝났는가(실행 추적이 본다, src/act/robot/find.ts): 가까이 보기가 지금 그 자리를 볼 장을 고를 수 있고(closerFrames), 고른 장이 모두 sinceMs 뒤에 찍혔다.
   *  그래서 참인 바로 뒤 가까이 보기는 새 사진이 모자라지 않고 비추기 뒤 사진만 본다. */
  spotReady(position: [number, number, number], sinceMs: number): boolean {
    if (this.closed) return false;
    return this.closerFrames(position, sinceMs).ok;
  }

  private async look(spot: LookSpot, picked: readonly EngineFrame[], detector: Detector, signal: AbortSignal | undefined, request?: string): Promise<CloserResult> {
    const passes: { frame: EngineFrame; view: CameraView; crop: Box; jpeg: Buffer; dets: Detection[] }[] = [];
    try {
      for (const frame of picked) {
        if (signal?.aborted) return this.closerMiss("aborted");
        if (this.closed) return this.closerMiss("closed");
        const view = frame.view!;
        const crop = cropBox(pixelOf(view, spot.position, frame)!, frame);
        const jpeg = cropJpeg(frame.jpeg, crop, frame);
        const r = await detector.detect(jpeg);
        passes.push({ frame, view, crop, jpeg, dets: r.detections.filter((d) => accepts(d)) });
      }
    } catch {
      return this.closerMiss(this.closed ? "closed" : "error");
    }
    if (this.closed) return this.closerMiss("closed");
    if (signal?.aborted) return this.closerMiss("aborted");
    // 감지하는 사이 입력이 끊겼으면(폰이 보낸 가장 새 프레임이 지금보다 너무 앞섬) 합치지 않는다
    if (this.inputCut()) return this.closerMiss("no_fresh_frames");
    const looks: CloserPass[] = passes.map((p) => ({
      frameId: p.frame.id, capturedAtMs: p.frame.capturedAtMs, view: p.view, width: p.frame.width, height: p.frame.height,
      dets: p.dets.map((d) => {
        const moved = toFrameDetection(d, p.crop, p.frame);
        return { ...moved, edge: onCropEdge(moved.box, p.crop) };
      }),
    }));
    // VLM은 물건 감지가 있는 가장 새 장(없으면 가장 새 장)을 본다: 결과·기록·VLM 답의 감지 번호가 모두 그 장 기준이다
    const objectAt = looks.findLastIndex((l) => l.dets.some((d) => closerObject(d)));
    const sentAt = objectAt < 0 ? looks.length - 1 : objectAt;
    const last = passes[sentAt]!;
    // 잘라 본 몇 장은 한 번에 합친다(closer_merge 하나, 집 상태 노드는 VLM 답까지 미룬다)
    const id = `${last.frame.id}.c${++this.closerSeq}`;
    this.o.world.send({ kind: "closer_merge", look: id, passes: looks, from: last.frame.id });
    this.o.emit({
      type: "observe", at_ms: this.clock.now(), frame_id: id, captured_at_ms: last.frame.capturedAtMs, yolo: yoloText(last.dets), vlm: null, closer: last.crop,
    });
    // 감지는 합쳤다: 여기서부터 끊기면(합친 변화로 그 단계가 끝남 등) VLM 답만 넣지 않고 실행한 가까이 보기로 돌려준다
    let r: VlmResult | null = null;
    if (!signal?.aborted) {
      // VLM은 잘라 키운 사진 한 장이고 감지 상자는 그 사진 픽셀이다
      const frame = { ...last.frame, id, jpeg: last.jpeg, sha256: sha256(last.jpeg), crop: last.crop };
      if (request) this.traceRequests.set(frame, request);
      const answer = this.pool.submitCloser(
        frame,
        last.dets.map((d, i) => ({ id: `d${i + 1}`, class: d.label, box: d.box, score: d.score })),
        signal,
      );
      r = answer ? await answer : { frameId: id, capturedAtMs: last.frame.capturedAtMs, scene: null, missing: "cap", costUsd: 0 };
      this.closerCount.costUsd += r.costUsd;
    }
    if (this.closed) return this.closerMiss("closed");
    // VLM 답을 넣기 바로 전에 다시 본다: 끊겼으면 aborted, 그사이 입력이 끊겼으면(폰 끊김) no_fresh_frames로 넣지 않는다.
    // 쓴 장이 그사이 낡은 것은 막지 않는다(붙잡은 장면·가만히 든 폰은 같은 사진이 이어진다)
    const stale = this.inputCut();
    const vlm: CloserVlm = !r || signal?.aborted ? "aborted" : r.scene && stale ? "no_fresh_frames" : r.missing ?? "ok";
    if (vlm === "aborted" || vlm === "no_fresh_frames") r = null;
    if (r) {
      this.o.emit({
        type: "observe", at_ms: this.clock.now(), frame_id: id, captured_at_ms: last.frame.capturedAtMs, yolo: null, vlm: sceneText(r.scene),
        ...(r.missing ? { vlm_missing: r.missing } : {}), closer: last.crop,
        // 재생 시험용: 가까이 본 사진의 VLM 답 원문·카메라·크기·잘라 본 사진의 YOLO 감지(잘라 키운 사진 픽셀)
        ...(r.scene ? { scene: r.scene, view: last.view, size: [last.frame.width, last.frame.height] as [number, number],
          dets: last.dets.map((d, i) => ({ id: `d${i + 1}`, class: d.label, box: [...d.box] as [number, number, number, number], score: d.score })) } : {}),
      });
    }
    // 3장이 안 된 새 물건 후보는 이 답이 그 감지에 사실을 답할 때만 만든다(답이 없거나 넣지 않으면 버린다)
    // 그 장의 카메라·크기·자른 자리: 집 상태 노드가 VLM 물건 상자를 트윈 자리로 옮긴다
    const at = { view: last.view, width: last.frame.width, height: last.frame.height, crop: last.crop };
    this.o.world.send(r?.scene
      ? { kind: "closer_scene", look: id, frame_id: last.frame.id, observed_ms: last.frame.capturedAtMs, scene: r.scene, at }
      : { kind: "closer_end", look: id });
    // 찾은 물건 id: VLM 합치기 뒤 집 상태 노드의 최종 표(그 답이 만든 물건 id 포함, VLM 답이 없으면 YOLO만으로 넣은 표)
    const ids = await this.o.world.closerIds(id);
    if (ids === "closed") return this.closerMiss("closed");
    if (ids === "timeout") return this.closerMiss("world_timeout");
    this.closerCount.looks++;
    const said = new Map<string, string[]>();
    for (const ob of r?.scene?.observations ?? []) said.set(ob.object_id, [...(said.get(ob.object_id) ?? []), ob.state]);
    // VLM이 상자로 답한 물건(YOLO 감지와 같은 물건이라 한 것은 빼고)도 찾은 것이다
    const byVlm: CloserFound[] = (r?.scene?.objects ?? []).filter((v) => v.det === null)
      .map((v) => ({ id: ids.get(v.id) ?? null, cls: v.cls as CloserFound["cls"], score: 0, facts: said.get(v.id) ?? [], via: "vlm" as const }));
    return {
      ok: true, frame_id: id, captured_at_ms: last.frame.capturedAtMs, crop: last.crop, frames: passes.length,
      // VLM이 답했으면 YOLO 감지는 VLM이 본 것(물건에 이어진 것)만 싣는다(VLM 무조건 우선: 가로 유리컵 r7에서 VLM은 아무것도 답하지 않았는데 「병 보임」이었다)
      found: [...last.dets.map((d, i) => ({ id: ids.get(`d${i + 1}`) ?? null, cls: d.label, score: Math.round(d.score * 100) / 100, facts: said.get(`d${i + 1}`) ?? [] }))
        .filter((x) => !r?.scene || x.id !== null || !closerObject({ label: x.cls, score: 1, box: [0, 0, 1, 1], edge: false } as never)), ...byVlm],
      summary: sceneText(r?.scene), vlm,
    };
  }

  /** 위에서 본 VLM 프레임 쌍: sinceMs 뒤에 찍혀 카메라가 있고 그 컵 안을 보는(topView, 컵 모양은 World State size_m의 cupInside) VLM 프레임 가운데
   *  topPairOf(TOP_CONFIRM 시간 조건, 내용물 확인과 같은 조건). 컵 자리는 잰 바닥 가운데(size_m.center), 모르면 자리(가까운 가장자리, edge로 본다)다.
   *  d1 상자(topBox, 잰 크기의 원기둥)를 만들 수 있는 장만 센다(짧은 컵을 낮게 보면 고정 높이 상자는 카메라 뒤로 넘어간다). 장마다 그 상자를 같이 돌려준다.
   *  컵이 없거나 사라졌거나 자리를 모르면 null. */
  private topPair(objectId: string, sinceMs: number): { obj: WorldObject; center: [number, number, number]; pair: [TopShot, TopShot] } | null {
    const obj = this.o.world.view()?.objects.find((o) => o.id === objectId && o.status !== "gone");
    if (!obj?.position) return null;
    const center = obj.size_m?.center ?? obj.position;
    const cup = cupInside(obj.size_m);
    const shape = boxShape(obj.size_m);
    const tops: (TopShot & { at: number })[] = [];
    for (const f of this.ring.frames()) {
      if (f.vlm === false || !f.view || f.capturedAtMs < sinceMs || !topView(f.view, center, cup, !obj.size_m?.center)) continue;
      const box = topBox(f.view, center, f, shape);
      if (box) tops.push({ frame: f, box, at: f.capturedAtMs });
    }
    const pair = topPairOf(tops);
    return pair ? { obj, center, pair } : null;
  }

  /** 위에서 비추기 단계가 끝났는가(실행 추적이 본다): sinceMs 뒤 그 컵 안을 내려다본 VLM 프레임 쌍이 있다. */
  topReady(objectId: string, sinceMs: number): boolean {
    return !this.closed && this.topPair(objectId, sinceMs) !== null;
  }

  /** 위에서 보기 한 번(가까이 보기와 같은 자리, 한 번에 하나). 쌍의 두 장을 촬영 순으로 컵 자리를 가운데로 잘라 감지기로 보고, 그 컵 하나만 d1(topBox를 잘라 키운 사진
   *  픽셀로 옮긴 상자)로 VLM 가까이 보기 자리에 TOP_NOTE와 보낸다. 답마다 topDropOf로 걸러 넣을 장만 World State applyTop으로 넣고 방송한다.
   *  옮겨졌으면(moved) 그 뒤 장은 보지 않는다. 감지는 대상 확인에만 쓰고 물건 합치기에는 넣지 않는다.
   *  쌍이 없거나 가장 새 장이 closerStaleMs보다 낡았으면 no_fresh_frames, 감지기가 없으면 no_detector, 가까이 보기가 돌거나 자리가 없으면 vlm_busy,
   *  첫 장 VLM 전에 끊기면 aborted. 결과의 found는 그 컵 하나(facts는 넣은 값들), top은 장마다 넣었는지와 그 까닭이다. */
  async topLook(spot: LookSpot, sinceMs: number, signal?: AbortSignal, request?: string): Promise<CloserResult> {
    if (this.closed) return this.closerMiss("closed");
    if (signal?.aborted) return this.closerMiss("aborted");
    const detector = this.o.detector;
    if (!detector) return this.closerMiss("no_detector");
    if (this.closing || !this.pool.closerFree()) return this.closerMiss("vlm_busy");
    const found = this.topPair(spot.id, sinceMs);
    if (!found || this.clock.now() - found.pair[1].frame.capturedAtMs > closerStaleMs(vlmStepMs(this.o.config))) return this.closerMiss("no_fresh_frames");
    this.closing = true;
    try {
      return await this.lookTop(found.obj, found.center, found.pair, detector, signal, request);
    } finally {
      this.closing = false;
    }
  }

  private async lookTop(start: WorldObject, at: [number, number, number], pair: [TopShot, TopShot], detector: Detector, signal: AbortSignal | undefined, request?: string): Promise<CloserResult> {
    const top: TopFrame[] = [];
    const kept: string[] = [];
    let last: { id: string; at: number; crop: Box } | null = null;
    let summary: string | null = null;
    let vlm: CloserVlm = "ok";
    for (const { frame, box: frameBox } of pair) {
      if (this.closed) return this.closerMiss("closed");
      if (signal?.aborted) {
        if (!last) return this.closerMiss("aborted");
        vlm = "aborted";
        break;
      }
      const view = frame.view!;
      const crop = cropBox(pixelOf(view, at, frame)!, frame);
      const jpeg = cropJpeg(frame.jpeg, crop, frame);
      let dets: Detection[];
      try {
        dets = (await detector.detect(jpeg)).detections.filter((d) => accepts(d));
      } catch {
        if (!last) return this.closerMiss(this.closed ? "closed" : "error");
        break;
      }
      const boxes = [...(this.frameBoxes.get(frame) ?? []), ...dets.map((d) => ({ label: d.label, box: toFrameBox(d.box, crop, frame) }))];
      const id = `${frame.id}.t${++this.closerSeq}`;
      this.topIds.add(id);
      // 위에서 비출 때는 컵이 사진 전체를 채울 수 있다. 감지기는 잘라 보되 내용물을 읽는 모델은 테두리와 수면을 함께 본다.
      const photo: Box = [0, 0, frame.width, frame.height];
      const cropFrame = { ...frame, id, crop: photo };
      if (request) this.traceRequests.set(cropFrame, request);
      const answer = this.pool.submitCloser(cropFrame, [{ id: "d1", class: start.cls, box: frameBox, score: 1 }], signal);
      const r: VlmResult = answer ? await answer : { frameId: id, capturedAtMs: frame.capturedAtMs, scene: null, missing: "cap", costUsd: 0 };
      this.topIds.delete(id);
      this.closerCount.costUsd += r.costUsd;
      if (this.closed) return this.closerMiss("closed");
      last = { id, at: frame.capturedAtMs, crop };
      if (signal?.aborted) {
        vlm = "aborted";
        break;
      }
      this.o.emit({
        type: "observe", at_ms: this.clock.now(), frame_id: id, captured_at_ms: frame.capturedAtMs, yolo: yoloText(dets), vlm: sceneText(r.scene),
        ...(r.missing ? { vlm_missing: r.missing } : {}), closer: crop,
      });
      if (r.missing) vlm = r.missing;
      summary = sceneText(r.scene) ?? summary;
      const objects = this.o.world.view()?.objects ?? [];
      const d = topDropOf({
        start: start.position!, now: objects.find((o) => o.id === start.id), others: objects.filter((o) => o.id !== start.id && o.cls === start.cls && o.status !== "gone"),
        // d1 is the box we asked about, not a vessel the model found: only the crop's own detections show a vessel there.
        scene: r.scene && { ...r.scene, objects: (r.scene.objects ?? []).filter((o) => o.det !== "d1") }, dets: boxes, box: frameBox, frame,
      });
      if ("drop" in d) {
        top.push({ frame_id: id, kept: false, why: d.drop });
        if (d.drop === "moved") break;
        continue;
      }
      kept.push(d.value);
      top.push({ frame_id: id, kept: true });
      this.o.world.send({ kind: "top", object_id: start.id, frame_id: frame.id, observed_ms: frame.capturedAtMs, value: d.value });
    }
    this.closerCount.looks++;
    return {
      ok: true, frame_id: last!.id, captured_at_ms: last!.at, crop: last!.crop, frames: pair.length,
      found: [{ id: start.id, cls: start.cls, score: 1, facts: kept }], summary, vlm, top,
    };
  }

  private closerMiss(why: CloserMiss): CloserResult {
    this.closerCount.failed++;
    return { ok: false, why };
  }

  /** 진행 중인 감지·VLM 요청이 끝날 때까지 기다린다(시험용). */
  async idle(): Promise<void> {
    while (this.detecting) await this.detecting;
    await this.pool.idle();
  }

  /** 닫기: 나가 있는 VLM 요청을 끊고 감지기를 닫는다. 닫은 뒤 끝난 결과는 내지 않는다. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pool.stop();
    this.queue.length = 0;
    await this.o.detector?.close?.();
    await this.detecting?.catch(() => {});
  }
}

/** 시험용 주입. detector는 null이면 감지기 없이(VLM만). */
export interface PipelineInject {
  detector?: Detector | null; vlm?: VlmClient; clock?: { now(): number }; recordingScenes?: RecordingSceneSource;
  /** 녹화 재생의 판단 LLM 답 저장소(사용자 FSM 판단 노드, NOONCHI_VIDEO_EXECUTION=1일 때만). */
  recordingJudgments?: import("../contract/userfsm.js").JudgmentStore;
}

/** 감지기 값: YOLO26n-seg(저장소 models/, BRAIN_YOLO_PATH로 파일 직접)와 관절 YOLO26n-pose(BRAIN_POSE_PATH), CPU 추론 스레드 수 BRAIN_YOLO_THREADS(8),
 *  실행 장치 BRAIN_YOLO_PROVIDER(auto·dml·cpu, 기본 auto), 관절 간격 BRAIN_POSE_EVERY(1 이상 정수, 기본 3). 틀린 장치·간격이면 오류. */
export function detectorSpec(env: Env, providerOverride?: Provider): DetectorSpec {
  const selected = env.BRAIN_YOLO_PROVIDER?.trim().toLowerCase() || "auto";
  const provider = providerOverride ?? PROVIDERS.find((p) => p === selected);
  if (!provider) throw new Error(`BRAIN_YOLO_PROVIDER는 auto·dml·cpu 중 하나여야 합니다(${env.BRAIN_YOLO_PROVIDER})`);
  return {
    modelPath: env.BRAIN_YOLO_PATH?.trim() || join(MODELS_DIR, DETECTOR_MODEL.file), posePath: env.BRAIN_POSE_PATH?.trim() || join(MODELS_DIR, POSE_MODEL.file),
    threads: Number(env.BRAIN_YOLO_THREADS) || 8, provider, poseEvery: poseEveryOf(env),
  };
}

function poseEveryOf(env: Env): number {
  const every = env.BRAIN_POSE_EVERY?.trim();
  const poseEvery = every ? Number(every) : 3;
  if (!Number.isInteger(poseEvery) || poseEvery < 1) throw new Error(`BRAIN_POSE_EVERY는 1 이상 정수여야 합니다(${env.BRAIN_POSE_EVERY})`);
  return poseEvery;
}

type DetectorConfig =
  | { kind: "local"; spec: DetectorSpec; required: boolean }
  | { kind: "remote"; options: Parameters<typeof createRemoteDetector>[0] };

export function loadDetectorConfig(env: Env): DetectorConfig {
  const mode = loadPerceptionMode(env);
  if (mode !== "aws-gpu") {
    return { kind: "local", spec: detectorSpec(env, mode === "local-cpu" ? "cpu" : undefined), required: mode === "local-cpu" };
  }
  const baseUrl = perceptionBaseUrl(env, "YOLO_BASE_URL", mode);
  const timeoutMs = Number(env.YOLO_TIMEOUT_MS?.trim() || "5000");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("YOLO_TIMEOUT_MS는 1 이상 2147483647 이하의 밀리초 정수여야 합니다.");
  }
  const pose = env.YOLO_POSE_MODEL?.trim() || "yolo26n-pose";
  return {
    kind: "remote",
    options: {
      baseUrl, model: env.YOLO_MODEL?.trim() || "yolo26s-seg", poseModel: pose.toLowerCase() === "off" ? null : pose,
      apiKey: env.YOLO_API_KEY?.trim() || "", poseEvery: poseEveryOf(env), timeoutMs,
    },
  };
}

/** 선택한 감지기를 만든다. 기존 설정은 로컬 워커를 열지 못할 때 VLM만 쓴다. */
export async function createDetector(env: Env, log: (line: string) => void): Promise<Detector | null> {
  const config = loadDetectorConfig(env);
  if (config.kind === "remote") return createRemoteDetector(config.options);
  const { spec, required } = config;
  if (!existsSync(spec.modelPath)) {
    const message = `YOLO 모델 파일이 없습니다(${spec.modelPath}). npx tsx scripts/brain-yolo-fetch.ts로 모델을 받으세요.`;
    if (required) throw new Error(`PERCEPTION_MODE=local-cpu. ${message}`);
    log(`[경고] ${message} VLM만 씁니다.`);
    return null;
  }
  if (spec.posePath && !existsSync(spec.posePath)) {
    log(`[경고] 관절 모델 파일이 없습니다(${spec.posePath}). 관절 없이 감지만 씁니다.`);
    spec.posePath = null;
  }
  try {
    return await WorkerDetector.create(spec);
  } catch (e) {
    const message = `YOLO를 불러오지 못했습니다(${e instanceof Error ? e.message : "알 수 없는 오류"}).`;
    if (required) throw new Error(`PERCEPTION_MODE=local-cpu. ${message} BRAIN_YOLO_PATH와 ONNX Runtime 설치를 확인하세요.`);
    log(`[경고] ${message} VLM만 씁니다.`);
    return null;
  }
}

/** 환경 변수로 관찰 흐름을 만든다. 가까이 보기는 같은 VLM 주소에 VLM_CLOSER_MODEL 모델로 보낸다. */
export async function createPipeline(o: {
  trace?: TracePort;
  needsHouseholdPhoto?: () => boolean;
  localize?: (frame:EngineFrame, header:FrameHeader)=>Promise<import("../contract/observe.js").PhotoFix>;
  env: Env; world: WorldPort; emit: (log: BrainLog) => void;
  onView?: (f: LatestFrame) => void;
  onFrame?: () => void; log: (line: string) => void; inject?: PipelineInject; dataset?: (f: EngineFrame) => void;
  onSeen?: (e: SeenEvent) => void;
  onDetected?: (jpeg: Buffer, result: DetectResult) => void;
  vlmFast?: () => boolean;
  walkEye?: (position: Plan2) => Plan2;
}): Promise<ObservationPipeline> {
  const config = loadObserveConfig(o.env);
  const perceptionMode = loadPerceptionMode(o.env);
  const made = o.inject?.vlm ? null : createInference(o.env);
  const vlm = o.inject?.vlm ?? made!.vlm;
  const closerVlm = made?.closerVlm ?? vlm;
  const detector = o.inject && "detector" in o.inject ? o.inject.detector ?? null : await createDetector(o.env, o.log);
  const closerNote = closerVlm.model !== vlm.model ? ` · 가까이 보기 VLM ${closerVlm.model}` : "";
  o.log(`관찰 흐름(${perceptionMode}): 엔진 프레임 ${config.engineMs}ms · VLM 프레임 ${vlmStepMs(config)}ms · 감지 ${detector ? `${detector.name}(${detector.provider})` : "없음(VLM만)"} · VLM ${vlm.model} 최근 ${config.vlmWindowFrames}장 동시 ${config.vlmMaxInflight}개${closerNote} · 감지 대기열 ${config.detectQueueMax}`);
  if (detector?.decoder === "jpeg-js") o.log("[경고] sharp를 불러오지 못했습니다. JPEG을 jpeg-js로 풉니다(한 장에 약 30ms 더 걸립니다).");
  if (o.dataset) o.log("[경고] 시험 자료 모으기가 켜져 있습니다. 엔진 프레임을 디스크에 씁니다.");
  if (config.keyword) o.log("[경고] VLM_FACTS_ONLY=1: VLM에 사진 한 장의 장면그래프(상태·자리·사람 → 물건 관계)만 묻습니다(하는 일·순간 동작 없음). 키워드 실험용입니다.");
  for (const w of config.warnings ?? []) o.log(w);
  return new ObservationPipeline({
    recordingScenes: o.env.NOONCHI_VIDEO_EXECUTION === "1" ? o.inject?.recordingScenes : undefined,
    perceptionMode, config, detector, vlm, closerVlm, world: o.world, emit: o.emit, onFrame: o.onFrame, onView: o.onView, onSeen: o.onSeen, dataset: o.dataset, onDetected: o.onDetected, localize:o.localize, needsHouseholdPhoto:o.needsHouseholdPhoto, vlmFast: o.vlmFast, clock: o.inject?.clock, trace: o.trace, walkEye: o.walkEye,
  });
}

function sceneTrace(graph: SceneGraph | null, dets: readonly SceneDetection[]): TraceOutput | null {
  if (!graph) return null;
  const kinds = new Map(dets.map(d => [d.id, d.class]));
  const said = graph.relations.flatMap(r => [r.subject, r.object]).map(e => kinds.get(e) ?? /^([a-z_]+)_\d+$/.exec(e)?.[1]).filter((c): c is string => !!c);
  const people = said.includes("person");
  const objects = said.some(c => c !== "person") || graph.relations.some(r => r.object === "none");
  return people ? objects ? "scene_people_objects" : "scene_people" : objects ? "scene_objects" : "scene_no_target";
}

/** 키워드 실험 모드 답의 추적 결과(PR #6 sceneTrace). */
function keywordTrace({ scene }: Awaited<ReturnType<typeof askKeywordScene>>): TraceOutput | null {
  if (!scene) return null;
  const people = scene.household?.people.length || scene.objects?.some(object => object.cls === "person");
  const objects = scene.objects?.some(object => object.cls !== "person") || scene.observations.length;
  return people ? objects ? "scene_people_objects" : "scene_people" : objects ? "scene_objects" : "scene_no_target";
}

/** 관찰 사건·가까이 보기 결과에 싣는 장면 글: 그 답의 관계를 낱말장 한국어 이름으로(자유 글 없음). 답이 없으면 null. */
const sceneText = (scene: SceneObservation | null | undefined): string | null =>
  !scene ? null : scene.relations?.length ? [...new Set(scene.relations.map(relationText))].join(" · ") : CHANGE_TEXT.vlmNone;

/** VLM 물건을 같은 사진 YOLO 감지에 잇는 상자 겹침(IoU) 하한. */
export const LINK_IOU = 0.3;

/** VLM이 det를 비워 답한 물건을 같은 사진의 YOLO 감지와 상자 겹침(IoU LINK_IOU 이상, 같은 종류 또는 마시는 그릇 무리)으로 잇는다(가장 많이 겹치는 것부터, 감지 하나에 하나).
 *  가로 유리컵 r6: 같은 잔이 YOLO 컵과 VLM 물건으로 두 id가 됐다. 상자는 VLM 비율 × 사진 크기를 엔진 프레임 픽셀로 본다. */
export function linkDets(scene: SceneObservation, dets: readonly SceneDetection[], width: number, height: number): SceneObservation {
  if (!scene.objects?.length || !dets.length) return scene;
  const taken = new Set(scene.objects.map((v) => v.det).filter((d): d is string => !!d));
  const iou = (a: readonly number[], b: readonly number[]) => {
    const x = Math.max(0, Math.min(a[0]! + a[2]!, b[0]! + b[2]!) - Math.max(a[0]!, b[0]!));
    const y = Math.max(0, Math.min(a[1]! + a[3]!, b[1]! + b[3]!) - Math.max(a[1]!, b[1]!));
    const inter = x * y;
    return inter / (a[2]! * a[3]! + b[2]! * b[3]! - inter || 1);
  };
  const pairs = scene.objects.flatMap((v, i) => (v.det !== null ? [] : dets
    .filter((d) => !taken.has(d.id) && sameDrinkware(d.class, v.cls))
    .map((d) => ({ i, d: d.id, s: iou([v.box.x * width, v.box.y * height, v.box.w * width, v.box.h * height], d.box) }))
    .filter((p) => p.s >= LINK_IOU)))
    .sort((a, b) => b.s - a.s);
  const objects = scene.objects.map((v) => ({ ...v }));
  const done = new Set<number>();
  for (const p of pairs) {
    if (done.has(p.i) || taken.has(p.d)) continue;
    objects[p.i]!.det = p.d;
    done.add(p.i);
    taken.add(p.d);
  }
  return { ...scene, objects };
}

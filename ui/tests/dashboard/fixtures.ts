import { createElement } from "react";
import type { EyeEvent, HealthView, ServerMessage } from "../../../src/contract/events.ts";
import type { WorldView } from "../../../src/contract/world.ts";
import type { PlanStep, PlanView } from "../../../src/contract/plan.ts";
import type { ScreenProps } from "../../src/dashboard/DashboardScreen";
import type { Detection } from "../../src/dashboard/detections";
import { hubOf } from "../../src/lib/hub";
import { createSeenStore, type SeenStore } from "../../src/dashboard/masks";
import { BOX_NAME } from "../../src/dashboard/words";
import type { SeenEvent } from "../../../src/contract/events.ts";

export const PHONE_URL = "http://192.168.0.7:8210/phone/";

export const HEALTH: HealthView = {
  ok: true, devices: 2, hub: "memory", transport: null, provider: "openai", model: "gpt-5-mini", twin: true, eye: true,
  home: { id: "mokryeon_180b", name: "한양목련 180B" }, phone_urls: [PHONE_URL], brain: true, mode: "test",
  ready: {
    ok: false, inference_mode: "openai", vlm: { base_url: "", model: "", key: false, reachable: false }, llm: { base_url: "", model: "", key: false, reachable: false },
    agent: { provider: "openai", base_url: "", model: "", key: false, reachable: false }, db: false,
  },
};
export const HUB = hubOf(HEALTH, true);

export const FRAME = { width: 640, height: 360 };
export const BOX: Detection = { label: "컵", score: 0.84, box: [296, 120, 332, 172] };
export const EYE_FRAMES = [
  { id: "overlap", ...FRAME, boxes: [{ label: "식탁", score: 0.91, box: [180, 160, 460, 360] }, BOX] },
  { id: "edge", ...FRAME, boxes: [{ label: "싱크대", score: 0.87, box: [0, 8, 640, 140] }] },
] satisfies ({ id: string } & typeof FRAME & { boxes: Detection[] })[];

const KIND = Object.fromEntries(Object.entries(BOX_NAME).map(([kind, name]) => [name, kind]));
/** 상자들(화면 이름·[왼쪽, 위, 오른쪽, 아래])을 상자를 꽉 채운 모양으로 담은 seen 사건. */
export function seenEvent(boxes: Detection[], frame = FRAME): SeenEvent {
  return {
    type: "seen", at_ms: 1, frame_id: "e1", captured_at_ms: 1, frame,
    shapes: boxes.map((d) => ({
      label: (KIND[d.label] ?? d.label) as SeenEvent["shapes"][number]["label"], score: d.score,
      mask: { at: [d.box[0], d.box[1], d.box[2] - d.box[0], d.box[3] - d.box[1]], cols: 1, rows: 1, bits: "gA==" },
    })),
  };
}
/** 그 seen을 든 저장소. null이면 빈 저장소. */
export function seenOf(boxes: Detection[] | null, frame = FRAME): SeenStore {
  const store = createSeenStore();
  if (boxes) store.set(seenEvent(boxes, frame));
  return store;
}

export function matchedEye(position: EyeEvent["position"] = [5, 4]): EyeEvent {
  return { position, height_m: 1.2, yaw_deg: 180, pitch_deg: -8, tracking: "ok", at: "2026-12-01T00:00:00.000Z" };
}

export function observedWorld(): WorldView {
  return {
    at_ms: 1000, frame_ms: 1000, vlm_missing: 0, yolo_missing: 0,
    eye: null, fixtures: [], devices: [], objects: [],
    person: { visible: true, since_ms: 1000, last_seen_ms: 1000, count: 1, position: [8, 4],
      position_ms: 1000, room: "living", room_label: "거실", near: [], holding: [], facts: {}, answered_ms: null },
  };
}

const STEPS: PlanStep[] = [
  { id: "cup:1", kind: "move", label: "식탁으로 가기", target: { objectId: "dining_table", room: "living" }, status: "pending" },
  { id: "cup:2", kind: "act", label: "컵 집기", target: { objectId: "cup" }, status: "pending" },
  { id: "cup:3", kind: "move", label: "싱크대로 가기", target: { objectId: "sink", room: "kitchen" }, status: "pending" },
  { id: "cup:4", kind: "act", label: "컵 내려놓기", target: { objectId: "sink" }, status: "pending" },
];

/** 컵 치우기 4단계 계획: n번째 단계가 지금(앞은 끝남, 뒤는 남음). */
export function planAt(n: number): PlanView {
  return {
    id: "cup", revision: n, origin: "mock", source: "planner", goal: "컵 치우기", judgment: "식탁 컵을 치우기로 했어요", dryRun: false,
    robot: { position: [10.6, 8.6], room: "living" }, path: [], legs: [],
    steps: STEPS.map((s, i) => ({ ...s, status: i + 1 < n ? "done" : i + 1 === n ? "active" : "pending" })),
    status: "running", updatedAt: "2026-11-09T00:00:00.000Z",
  };
}
export const PLAN = planAt(1);

export const CLEAR_CUP = "컵 치우기";
export const REASON = "사람이 자리를 비운 뒤에도 컵이 식탁에 남아 있어요.";
/** 컵 갈래 판단 고정 자료: 행동, 일어난 화살표(출발 상태 from·번호 index·도착 to·사건 on·조건 when, 배운 뒤 기억 src/brain/decision.ts CUP_FSM_MEMORY와 같은 글),
 *  그 뒤 사람 상태(state), seed에 없던 화살표인가(learned), 판단 LLM의 생각 한 문장. */
export interface Branch { action: string; state: string; from: string; index: number; to: string; on: string; when?: string; learned?: boolean; reasoning: string }
export const BRANCHES = {
  clear: { action: CLEAR_CUP, state: "away", from: "drinking", index: 0, to: "*", on: "사용자가 먹거나 마시기를 끝내고 다른 일로 넘어간다.", learned: true, reasoning: REASON },
  water: { action: "컵에 물 채워 주기", state: "drinking", from: "drinking", index: 1, to: "drinking", on: "사용자가 마시던 것을 다 마시고 계속 먹는다.", when: "식탁에 앉아 있다.", reasoning: "식사 중인데 컵이 비어 있어요." },
  cola: { action: "컵에 콜라 따라 주기", state: "watching_tv", from: "watching_tv", index: 0, to: "watching_tv", on: "사용자가 TV를 보며 마시던 것을 다 마신다.", when: "같이 마시는 중이었다.", reasoning: "TV를 보는 중인데 컵이 비어 있어요." },
} as const satisfies Record<string, Branch>;
/** 「그대로 두기」를 고른 뒤 말풍선 카드 말(src/act/labels.ts SAY_TEXT.left). */
const BRANCH_TASKS = ["컵 치우기", "사용자에게 물어보기", "세탁물 건조기로 옮기기", "에어컨 켜기", "컵에 물 채워 주기", "컵에 콜라 따라 주기"];

/** 판단 방송 한 줄. b가 null이면 대기(-1). */
export function branchDecision(b: Branch | null, seq: number): ServerMessage {
  return {
    type: "brain",
    event: {
      type: "decision", at_ms: 1_794_214_804_000 + seq * 5000, id: `fsm-${seq}`, seq, text_sent: "관찰", status: "valid",
      prediction: { observation: "관찰", reasoning: b?.reasoning ?? "할 일이 없어요.", task_index: b ? BRANCH_TASKS.indexOf(b.action) : -1 },
      action: b?.action ?? null,
      fsm: b ? { state: b.state, from: b.from, next_index: b.index, to: b.to, on: b.on, when: b.when ?? null, action: b.action, learned: b.learned ?? false }
        : { state: "drinking", from: null, next_index: -1, to: null, on: null, when: null, action: null, learned: false },
      memory_version: 1,
      world: { objects: [], person_visible: false, vlm_missing: 0, yolo_missing: 0 },
    },
  };
}

/** 트윈 칸 지도 자리에 넣는 그림(캔버스). */
export const MAP = createElement("canvas", { "data-fixture-map": "" });

/** n번째 순간의 화면 자료(0 지켜보기, 1~4 계획 단계). */
export function screenAt(n: number, over: Partial<ScreenProps> = {}): ScreenProps {
  const plan = n > 0 ? planAt(n) : null;
  return {
    index: n, plan, step: plan ? plan.steps[n - 1]! : null, connected: true, map: MAP, mapReady: true,
    phone: { kind: "live", url: PHONE_URL }, seen: seenOf([BOX]),
    hub: HUB, reflecting: null, learning: false, onLearning: null, compare: null, onCompare: null, system: null,
    ...over,
  };
}

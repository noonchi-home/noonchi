// 사용자 FSM 서버 잇기(src/server/home/userfsm.ts): /userfsm/happened → 그날 기록 · 행동 실행(판단 기록 · TV 끄기 요청), 밤 → 새 판본.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type { DecisionRecord } from "../src/contract/events.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import type { FsmJudgment } from "../src/brain/index.js";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { HOUSEHOLD_KINDS } from "../src/devices/kinds.js";
import type { HomeCore } from "../src/server/home/core.js";
import { onUserFsmJudgment, startUserFsmAct, userFsmNight, userFsmTvAllowed } from "../src/server/home/userfsm.js";

const T = (sec: number) => Date.parse("2026-12-03T10:00:00+09:00") + sec * 1000;
const fact = (value: string) => ({ value, certainty: "confirmed" as const, at_ms: T(0), since_ms: T(0) });
const cup: WorldObject = {
  id: "cup_1", cls: "cup", position: [7, 0.75, 3], surface: "table_1", surface_label: "식탁", room: "living", error_m: null, status: "present",
  first_seen_ms: T(0), last_seen_ms: T(30), last_in_view_ms: T(30), facts: { place: fact("on_table") }, answered_ms: T(30), devices: [],
  closer_hold: false, followed_by: null,
} as unknown as WorldObject;
const view = { at_ms: T(30), objects: [cup], fixtures: [], devices: [], person: { visible: false, count: 0, holding: [], facts: {} },
  household_photo: null, vlm_missing: 0, yolo_missing: 0 } as unknown as WorldView;
const V3: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 16, next: [
    { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
  ] },
  { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
  { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
  { id: "watching_tv done", next: [] },
] };

function rig() {
  const pushed: [string, any][] = [];
  let now = T(40);
  const core = {
    ctx: { runtimeDir: mkdtempSync(tmpdir() + "/userfsm-server-"), log: () => {}, env: {}, history: { db: { offsetMinutes: 540 } } },
    twin: { home: { id: "h" } },
    specOf: new Map([["tv_living", { kind: HOUSEHOLD_KINDS.viewerPower }], ["lamp", { kind: "light" }]]),
    out: { brain: { push: (topic: string, body: unknown) => pushed.push([topic, body]) } },
    brainMirror: { rev: () => 7 },
    tracker: { placed: () => new Map(), prepareManualCup: () => {}, cancelFsmCup: () => {} },
    nowMs: () => now,
    view: () => view,
    userFsm: { states: [] }, userFsmVersions: null, userFsmAct: null, userFsmTv: null,
  } as unknown as HomeCore;
  startUserFsmAct(core);
  core.userFsm = V3;
  return { core, pushed, at: (ms: number) => { now = ms; } };
}

const judgment = (sec: number, trigger: string, happened: FsmJudgment["happened"], state: string): FsmJudgment =>
  ({ observed_ms: T(sec), trigger, happened, state });

describe("사용자 FSM 서버 잇기", () => {
  it("처음은 빈 판본(0)으로 돌고, 판단마다 그날 기록에 쌓는다", () => {
    const { core } = rig();
    expect(core.userFsmVersions!.latest()).toMatchObject({ version: 0, fsm: { states: [] } });
    onUserFsmJudgment(core, judgment(20, "drinking started", [], "drinking done"));
    expect(core.userFsmVersions!.records(1)).toHaveLength(1);
  });

  it("Timeout의 clear cup은 식탁 위 그 컵의 컵 치우기 판단 기록(/brain/decision, 검사 통과)이 된다", () => {
    const { core, pushed } = rig();
    onUserFsmJudgment(core, judgment(44, "none", [{ t: T(43), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: T(43), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" }], "drinking done"));
    const decisions = pushed.filter(([topic]) => topic === "/brain/decision");
    expect(decisions).toHaveLength(1);
    const body = decisions[0]![1] as { decision: DecisionRecord; rev: number; check: { ok: boolean } };
    expect(body.rev).toBe(7);
    expect(body.check.ok).toBe(true);
    expect(body.decision).toMatchObject({ action: "컵 치우기", manualCup: { target: "cup_1", userFsm: true } });
  });

  it("turn off tv는 TV에 FSM 끄기 요청(/brain/tv_intent, manual_fsm)을 내고, 실행은 그 요청만 기한 안에 허락한다", () => {
    const { core, pushed, at } = rig();
    onUserFsmJudgment(core, judgment(101, "left seat(sofa)", [{ t: T(101), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: T(101), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" }], "watching_tv done"));
    const offers = pushed.filter(([topic]) => topic === "/brain/tv_intent").map(([, b]) => b);
    expect(offers).toEqual([expect.objectContaining({ op: "offer", source: "manual_fsm", kind: "tv_off", target_id: "tv_living", goal_id: null })]);
    const job = offers[0] as { id: string; target_id: string; until_ms: number };
    expect(userFsmTvAllowed(core, job)).toBe(true);
    expect(userFsmTvAllowed(core, { ...job, id: "tv:9" })).toBe(false);
    at(job.until_ms);
    expect(userFsmTvAllowed(core, job)).toBe(false);
  });

  it("밤은 그날 기록으로 새 판본을 저장하고 판단 노드 FSM을 그 판본으로 바꾼다(타이머 16초)", async () => {
    const { core } = rig();
    onUserFsmJudgment(core, judgment(20, "drinking started", [], "drinking done"));
    const llm = { complete: async (_m: PamMessage[]) => JSON.stringify({ ...V3, states: V3.states.map((s) => (s.timerSec ? { ...s, timerSec: 10 } : s)) }) };
    const saved = await userFsmNight(core, llm);
    expect(saved).toMatchObject({ version: 1, day: 1 });
    expect(core.userFsm).toBe(saved.fsm);
    expect(core.userFsm.states.find((s) => s.id === "drinking ongoing")?.timerSec).toBe(16);
    expect(core.userFsmVersions!.day()).toBe(2);
  });
});

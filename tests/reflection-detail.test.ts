// 반성 하나 읽기(src/brain/history/reflection-detail.ts, GET /api/reflection/:day): 화면이 단계마다 쓰는 자료.
// 채택 검사가 없어 후보마다 발생 판정(moments)만 싣는다. 예전 기록의 검사 숫자 칸(n·k·비율·통과·p0·base_rate·p_value)과 모델이 쓴 글은 내보내지 않는다.
// 새 판본 그림(after_graph)으로 빠진 배운 화살표도 보인다.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ASK_ACTION } from "../src/act/tasks.js";
import { CUP_FSM_MEMORY, type FsmMemory } from "../src/brain/decision.js";
import { withRuntimeHistory } from "../src/brain/history/runtime.js";
import { HistoryDb, addDays } from "../src/brain/history/db.js";
import { REFLECT_TEXT } from "../src/brain/history/labels.js";
import { memoryForDay } from "../src/brain/history/reflect.js";
import { reflectionDetail } from "../src/brain/history/reflection-detail.js";
import { fetchRetry } from "../src/shared/net.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { fsmLlmEnv, startFakeFsmLlm, type FakeFsmLlm } from "./helpers/fake-llm.js";

const DAY = "2026-11-27";
const ask = CUP_FSM_MEMORY.states.find((s) => s.id === "drinking")!.next.find((e) => e.action === ASK_ACTION)!;
const learnedMemory: FsmMemory = { ...CUP_FSM_MEMORY, states: CUP_FSM_MEMORY.states.map((s) => s.id !== "drinking" ? s : { ...s, next: s.next.map((e) => e === ask ? { ...e, action: "컵 치우기" } : e) }) };
/** 저장된 검사 한 줄. 예전 기록의 숫자 칸(n·k·비율·통과·검정)이 남아 있어도 화면 자료에는 나가지 않는다. */
const check = (o: Record<string, unknown>) => ({ state: "drinking", action: "컵 치우기", to: ask.to, on: ask.on, when: null, n: 2, k: 2, unknown: 0, rate: 1, base_rate: 0, p0: 0.01, p_value: 0.0001, passed: true, moments: [], ...o });
const OLD_NUMBERS = ["\"n\"", "\"k\"", "\"unknown\"", "\"rate\"", "\"passed\"", "\"p0\"", "base_rate", "p_value", "alpha", "window_s", "rate_min", "seen_min"];

/** 예전 밤 반성이 남긴 기록 한 벌(HistoryDb.saveNight 한 트랜잭션: 그날 판본 고정·로봇·후보 판본·반성 줄). 반성 읽기는 이 기록을 읽는다. */
function nightSave(db: HistoryDb, a: { day: string; appliesDay: string; robot: unknown; candidates: unknown; atMs: number; learnedCount: number; found: Record<string, unknown>; used: Record<string, unknown> }) {
  return db.saveNight({
    day: a.day, appliesDay: a.appliesDay, robot: a.robot, candidates: a.candidates, pin: () => memoryForDay(db, a.day),
    reflection: (version) => ({ atMs: a.atMs, text: REFLECT_TEXT.done(version, a.appliesDay) + (a.learnedCount ? ` · ${REFLECT_TEXT.learned(a.learnedCount)}` : ""),
      data: { day: a.day, ok: true, version, applies_day: a.appliesDay, ...a.found, ...a.used } }),
  });
}

function saved(db = HistoryDb.memory()): HistoryDb {
  const at = Date.parse(`${DAY}T15:03:00+09:00`);
  nightSave(db, {
    day: DAY, appliesDay: "2026-11-28", robot: learnedMemory, candidates: { initial_state: "away", states: [] }, atMs: at, learnedCount: 1, used: {},
    found: {
      learned: [{ from: "drinking", to: ask.to, on: ask.on, when: null, action: "컵 치우기" }], active: [], rejected: null,
      dropped: [{ from: "cooking", to: "cooking", on: "모델 글", action: "세탁물 건조기로 옮기기", kept: false, reason: "settings" }],
      chunks: [{ start: "08:10:00", end: "08:24:30", state: "drinking", room: "kitchen" }],
      did: [{ action: "컵 치우기", at: "14:41:10", via: "person" }],
      checks: [
        check({ moments: [{ day: DAY, at: "14:40:20", verdict: "followed", action_at: "14:41:10", via: "person" }] }),
        check({ on: "모델 글 둘", n: 3, k: 1, rate: 1 / 3, p_value: 0.0297, passed: false, moments: [
          { day: DAY, at: "14:40:20", verdict: "followed", action_at: "14:41:10", via: "person" }, { day: DAY, at: "16:00:00", verdict: "not_followed", action_at: null, via: null },
        ] }),
        check({ state: "watching_tv", to: "watching_tv", action: "에어컨 켜기", on: "모델 글 셋", n: 1, k: 1, p_value: 0.01, passed: false }),
      ],
    },
  });
  db.add("reflection", Date.parse("2026-11-26T23:30:00+09:00"), "반성 기억 안 씀: 모델 까닭", { data: { day: "2026-11-26", ok: false, version: null, applies_day: null, rejected: "모델 까닭" } });
  return db;
}

describe("반성 하나 읽기", () => {
  it("성공한 밤: 전·후 판본, 그날 FSM 그림, 새 판본 그림, 덩어리, 한 일, 뺀 후보, 배운 화살표의 전 행동을 준다. 채택 기준 칸(창·비율)은 없다", () => {
    const d = reflectionDetail(saved(), DAY);
    expect(d).toMatchObject({ ok: true, day: DAY, state: "done", rejected: false, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" }, skipped_to: null });
    for (const key of ["window_s", "rate_min", "seen_min"]) expect(d).not.toHaveProperty(key);
    expect(d.graph.states).toEqual(CUP_FSM_MEMORY.states.map((s) => s.id));
    expect(d.graph.edges).toContainEqual({ from: "drinking", to: "*", action: ASK_ACTION });
    expect(d.graph.edges).toContainEqual({ from: "away", to: "drinking", action: null });
    expect(d.after_graph?.edges).toContainEqual({ from: "drinking", to: "*", action: "컵 치우기" });
    expect(d.after_graph?.edges).not.toContainEqual({ from: "drinking", to: "*", action: ASK_ACTION });
    expect(d.chunks).toEqual([{ start: "08:10:00", end: "08:24:30", state: "drinking", room: "kitchen" }]);
    expect(d.did).toEqual([{ action: "컵 치우기", at: "14:41:10", via: "person" }]);
    expect(d.dropped).toEqual([{ from: "cooking", to: "cooking", action: "세탁물 건조기로 옮기기", reason: "settings", seen: null, fired: null }]);
    expect(d.learned).toEqual([{ from: "drinking", to: ask.to, action: "컵 치우기", was: ASK_ACTION, was_to: ask.to }]);
  });

  it("같은 (출발 상태, 도착, 행동) 후보는 하나로 묶고 발생을 합친다(같은 날·시각 발생은 한 번). 후보마다 숫자 칸은 없다", () => {
    const d = reflectionDetail(saved(), DAY);
    expect(d.checks.map((c) => [c.state, c.to, c.action, c.moments.map((m) => [m.at, m.verdict])])).toEqual([
      ["drinking", ask.to, "컵 치우기", [["14:40:20", "followed"], ["16:00:00", "not_followed"]]],
      ["watching_tv", "watching_tv", "에어컨 켜기", []],
    ]);
    for (const c of d.checks) expect(Object.keys(c).sort()).toEqual(["action", "moments", "state", "to", "today"]);
    expect(d.candidates).toEqual([{ state: "drinking", to: ask.to, action: "컵 치우기" }, { state: "watching_tv", to: "watching_tv", action: "에어컨 켜기" }]);
  });

  it("모델이 쓴 글과 예전 기록의 검사 숫자 칸(n·k·비율·통과·p0·base_rate·p_value)은 내보내지 않는다(거절된 반성의 까닭 글도)", () => {
    const db = saved();
    const failed = reflectionDetail(db, "2026-11-26");
    expect(failed).toMatchObject({ state: "failed", rejected: true, after: null, after_graph: null });
    const text = JSON.stringify([reflectionDetail(db, DAY), failed]);
    for (const key of [...OLD_NUMBERS, "\"on\"", "\"when\"", "\"text\"", "\"description\"", "모델 글", "모델 까닭", ask.on]) expect(text).not.toContain(key);
  });

  it("전에 배운 화살표가 새 판본에서 빠지면(그날 반성이 내지 않음) 새 판본 그림에 없다", () => {
    const db = HistoryDb.memory();
    db.saveMemory({ kind: "fsm", memory: learnedMemory, day: addDays(DAY, -1), appliesDay: DAY, source: "reflection" });
    nightSave(db, {
      day: DAY, appliesDay: "2026-11-28", robot: CUP_FSM_MEMORY, candidates: { initial_state: "away", states: [] }, atMs: Date.parse(`${DAY}T15:03:00+09:00`), learnedCount: 0, used: {},
      found: { learned: [], active: [], dropped: [], rejected: null, chunks: [], did: [], checks: [check({})] },
    });
    const d = reflectionDetail(db, DAY);
    expect(d.graph.edges).toContainEqual({ from: "drinking", to: "*", action: "컵 치우기" });
    expect(d.after_graph?.edges).not.toContainEqual({ from: "drinking", to: "*", action: "컵 치우기" });
    expect(d.after_graph?.edges).toContainEqual({ from: "drinking", to: "*", action: ASK_ACTION });
  });

  it("하루 마치기로 넘긴 날이면 넘긴 날을, 반성이 없으면 none과 그날 쓸 FSM 그림을 준다", () => {
    const db = saved();
    db.skipDay(Date.parse(`${DAY}T15:04:00+09:00`), DAY);
    expect(reflectionDetail(db, DAY).skipped_to).toBe("2026-11-28");
    const none = reflectionDetail(db, "2026-11-20");
    expect(none).toMatchObject({ state: "none", rejected: false, checks: [], after: null, after_graph: null });
    expect(none.graph.states.length).toBeGreaterThan(0);
  });
});

describe("컵·TV 습관 검사", () => {
  it("저장된 습관의 규칙(rule)과 발생 결과(outcome)를 그대로 싣고, 규칙이 다르면 같은 (출발, 도착, 행동)이어도 묶지 않으며, 그날 발생이 있는지(today)를 싣는다", () => {
    const db = HistoryDb.memory();
    const at = Date.parse(`${DAY}T23:30:00+09:00`);
    nightSave(db, {
      day: DAY, appliesDay: "2026-11-28", robot: learnedMemory, candidates: { initial_state: "away", states: [] }, atMs: at, learnedCount: 0, used: {},
      found: { learned: [], active: [], rejected: null, dropped: [], chunks: [], did: [], checks: [
        check({ rule: "cup_leave_clear", n: 3, k: 2, passed: false, moments: [{ day: "2026-11-26", at: "08:00:00", verdict: "followed", action_at: "08:00:40", via: "person", outcome: "put_away" }, { day: DAY, at: "08:00:00", verdict: "not_followed", action_at: null, via: null, outcome: "reused" }] }),
        check({ rule: "cup_after_next", state: "drinking", n: 2, k: 2, passed: true, moments: [{ day: "2026-11-26", at: "08:00:00", verdict: "followed", action_at: "08:00:40", via: "person", outcome: "put_away" }] }),
      ] },
    });
    const d = reflectionDetail(db, DAY);
    expect(d.checks.map((c) => [c.rule, c.today])).toEqual([["cup_leave_clear", true], ["cup_after_next", false]]);
    expect(d.checks[0]!.moments.map((m) => m.outcome)).toEqual(["put_away", "reused"]);
    db.close();
  });
});

describe("GET /api/reflection/:day", { timeout: 20_000 }, () => {
  let srv: RunningServer | undefined;
  let fakeLlm: FakeFsmLlm | undefined;
  afterEach(async () => {
    await srv?.close(); srv = undefined;
    await fakeLlm?.close(); fakeLlm = undefined;
  });

  it("기록 DB의 그날 반성을 읽는다: done, 넘긴 날, FSM 그림. 검사 숫자·기준·모델 글 칸은 없다", async () => {
    const runtime = mkdtempSync(join(tmpdir(), "rt-"));
    await withRuntimeHistory(runtime, (w) => {
      saved(w).skipDay(Date.parse(`${DAY}T15:04:00+09:00`), DAY);
    });
    const today = DAY;
    fakeLlm = await startFakeFsmLlm();
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: runtime, ...fsmLlmEnv(fakeLlm) }, log: () => {} });
    const body = await fetchRetry(`${srv.url}/api/reflection/${today}`);
    const raw = await body.text();
    expect(JSON.parse(raw)).toMatchObject({ ok: true, day: today, state: "done", skipped_to: addDays(today, 1) });
    expect(JSON.parse(raw).graph.states.length).toBeGreaterThan(0);
    for (const key of [...OLD_NUMBERS, "\"text\"", "\"on\""]) expect(raw).not.toContain(key);
    expect((await fetchRetry(`${srv.url}/api/reflection/2026-13-40`)).status).toBe(400);
  });
});

// 컵 습관(시나리오 1): 코드가 쓴 컵 사건으로 「일어나면 바로 정리」(cup_leave_clear) · 「사용이 끝난 뒤 정리」(cup_after_next)를 고르고(채택 검사 없음)
// 고정 글 화살표로 쓴다. 밤 흐름은 컵 사건이 있으면 반성 LLM의 컵 치우기 후보 대신 이것을 쓰고(D1), 반성 답이 거절이어도 코드 습관으로 저장한다.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CUP_LEAVE_ON, CUP_NEXT_ON, cupChecks, cupRuleOf, withCupRule, type CupDay } from "../src/brain/history/cup-rules.js";
import { CUP_FSM_MEMORY, type FsmMemory } from "../src/brain/decision.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { runNight } from "../src/brain/history/night.js";
import type { CupEvent } from "../src/contract/cup.js";
import { pamClientFor, startFakePamLlm } from "./helpers/pam.js";
import { CANDIDATES_ASK_THEN_CLEAR, markLeaveAt, oneChunkPerLine, tmp } from "./helpers/night-fakes.js";

const ev = (sec: number, kind: CupEvent["kind"], by?: "resident" | "assistance") =>
  ({ home: "h", cup: "cup_1", surface: "table_1", atMs: sec * 1000, originId: `${kind}:${sec}`, sec, kind, ...(by ? { by } : {}) }) as CupEvent & { sec: number };
const day = (d: string, events: (CupEvent & { sec: number })[], robot: [number, number][] = []): CupDay => ({ day: d, start: 0, end: 86_400, events, robot });
const first = (t: number) => [ev(t, "cup_left"), ev(t + 40, "put_away", "resident")];       // ①
const helped = (t: number) => [ev(t, "cup_left"), ev(t + 30, "put_away", "assistance")];     // ②
const early = (t: number) => [...helped(t), ev(t + 90, "missed")];                           // ③
const again = (t: number) => [ev(t, "cup_left"), ev(t + 70, "reused")];                      // ④

describe("컵 습관 고르기(채택 검사 없음)", () => {
  const NUMBERS = ["n", "k", "unknown", "rate", "passed", "p_value", "p0", "base_rate"];
  const verdicts = (c: { moments: { verdict: string }[] }) => c.moments.map((m) => m.verdict);
  it("①×2 → 일어나면 바로 정리. 검사 결과에 숫자 칸(n·k·비율·통과)이 없다", () => {
    const r = cupChecks([day("A", [...first(3600), ...first(7200)])]);
    for (const key of NUMBERS) expect(r.leave).not.toHaveProperty(key);
    expect(verdicts(r.leave)).toEqual(["followed", "followed"]);
    expect(r.rule).toBe("cup_leave_clear");
  });
  it("①×1 → 일어나면 바로 정리(횟수·비율 조건 없음)", () => {
    expect(cupChecks([day("A", first(3600))]).rule).toBe("cup_leave_clear");
  });
  it("따라오지 않은 발생이 많아도 사용자가 한 번 치웠으면 바로 정리", () => {
    const stayed = (t: number) => [ev(t, "cup_left"), ev(t + 60, "stayed")];
    const r = cupChecks([day("A", [...first(3600), ...stayed(7200), ...stayed(10800), ...stayed(14400)])]);
    expect(verdicts(r.leave)).toEqual(["followed", "not_followed", "not_followed", "not_followed"]);
    expect(r.rule).toBe("cup_leave_clear");
  });
  it("①×2 + ② → 그대로 바로 정리(② 는 못 봄)", () => {
    const r = cupChecks([day("A", [...first(3600), ...first(7200)]), day("B", helped(3600), [[3601, 3700]])]);
    expect(verdicts(r.leave)).toEqual(["followed", "followed", "unseen"]);
    expect(r.rule).toBe("cup_leave_clear");
  });
  it("①×2 + ② + ③ + ④ → 반례(치운 뒤 돌아옴 · 다시 마심)가 있으면 다음 활동 관찰", () => {
    const r = cupChecks([day("A", [...first(3600), ...first(7200)]), day("B", helped(3600), [[3601, 3700]]), day("C", [...early(3600), ...again(7200)], [[3601, 3700]])]);
    expect(r.rule).toBe("cup_after_next");
    expect(r.leave.moments.map((m) => m.outcome)).toEqual(["put_away", "put_away", "assistance", "missed", "reused"]);
    expect(verdicts(r.after)).toEqual(["followed", "followed", "unseen"]);
    expect(r.counter).toBe(2);
  });
  it("사용자가 치운 적이 없으면(열린 사건 · 로봇만 치움) 규칙 없이 seed(떠날 때 묻기)", () => {
    expect(cupChecks([day("A", [ev(3600, "cup_left")])]).rule).toBeNull();
    expect(cupChecks([day("B", helped(3600), [[3601, 3700]])]).rule).toBeNull();
  });
  it("③의 로봇 구간은 못 봄으로 넣지 않는다: 치운 뒤 돌아온 발생은 따라오지 않은 것이다", () => {
    const r = cupChecks([day("A", [...first(3600), ...first(7200)]), day("C", early(3600), [[3601, 3700]])]);
    expect(verdicts(r.leave)).toEqual(["followed", "followed", "not_followed"]);
  });
});

describe("컵 습관 화살표", () => {
  it("바로 정리: 마시는 중 묻기 자리를 컵 치우기로", () => {
    const m = withCupRule(CUP_FSM_MEMORY, "cup_leave_clear");
    expect(m.states.find((s) => s.id === "drinking")!.next[0]).toEqual({ to: "*", on: CUP_LEAVE_ON, action: "컵 치우기" });
    expect(cupRuleOf("drinking", { to: "*", on: CUP_LEAVE_ON, action: "컵 치우기" })).toBe("cup_leave_clear");
  });
  it("다음 활동 관찰: 마시는 중 → 자리에 없음(행동 없음), 자리에 없음 → 어느 상태로든 컵 치우기, 돌아와 마심은 그대로", () => {
    const m = withCupRule(CUP_FSM_MEMORY, "cup_after_next");
    expect(m.states.find((s) => s.id === "drinking")!.next[0]).toEqual({ to: "away", on: CUP_LEAVE_ON });
    const away = m.states.find((s) => s.id === "away")!.next;
    expect(away.at(-1)).toEqual({ to: "*", on: CUP_NEXT_ON, action: "컵 치우기" });
    expect(away[0]).toEqual({ to: "drinking", on: "사용자가 돌아와 먹거나 마신다." });
    expect(cupRuleOf("drinking", { to: "away", on: CUP_LEAVE_ON, action: null })).toBe("cup_after_next");
    expect(cupRuleOf("away", { to: "*", on: CUP_NEXT_ON, action: "컵 치우기" })).toBe("cup_after_next");
  });
  it("null이면 기억을 그대로 둔다", () => {
    expect(withCupRule(CUP_FSM_MEMORY, null)).toEqual(CUP_FSM_MEMORY);
  });
});

describe("밤 반성의 컵 습관", () => {
  const at = (d: string, hms: string) => Date.parse(`${d}T${hms}+09:00`);
  /** 그날 기록 줄 하나(마시는 중)와 컵 사건들. */
  function cupDay(db: HistoryDb, d: string, events: [string, CupEvent["kind"], ("resident" | "assistance")?][]) {
    db.add("world", at(d, "07:59:00"), "사람 먹거나 마시는 중", {});
    for (const [hms, kind, by] of events)
      db.add("household", at(d, hms), "컵 사용 관측", { subject: "cup_1", data: { event: "cup_observation", observation: { home: "h", cup: "cup_1", surface: "table_1", atMs: at(d, hms), originId: `${d}${hms}`, kind, ...(by ? { by } : {}) } } });
  }
  const twice: [string, CupEvent["kind"], "resident"?][] = [["08:00:00", "cup_left"], ["08:00:40", "put_away", "resident"], ["09:00:00", "cup_left"], ["09:00:40", "put_away", "resident"]];
  const drinkingEdge = (db: HistoryDb, version: number) => (db.memoryVersion(version)!.memory as FsmMemory).states.find((s) => s.id === "drinking")!.next[0];

  it("컵 사건이 있으면 LLM 컵 후보 대신 컵 셈으로 화살표를 쓰고, 반례가 없는 밤은 바로 정리 검사만 싣는다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      cupDay(db, "2026-11-10", twice);
      const r = await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      expect(r.ok).toBe(true);
      if (!r.ok) throw new Error(r.error);
      expect(drinkingEdge(db, r.version)).toMatchObject({ on: CUP_LEAVE_ON, action: "컵 치우기" });
      expect(r.checks.filter((c) => c.action === "컵 치우기").map((c) => c.rule ?? null)).toEqual(["cup_leave_clear"]);
      const night = (db.list({ kinds: ["reflection"], limit: 5 }).at(-1)!.data as { did?: { action: string; at: string; via: string }[] }).did;
      expect(night).toEqual([{ action: "컵 치우기", at: "08:00:40", via: "person" }, { action: "컵 치우기", at: "09:00:40", via: "person" }]);
      db.close();
    } finally {
      await pam.close();
    }
  });

  it("반례(돌아와 다시 마심)가 있는 밤은 두 검사를 싣고 다음 활동 관찰 화살표를 쓴다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      cupDay(db, "2026-11-10", twice);
      cupDay(db, "2026-11-11", [["08:00:00", "cup_left"], ["08:01:10", "reused"]]);
      const r = await runNight(db, pamClientFor(pam), "2026-11-11", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      expect(r.checks.filter((c) => c.action === "컵 치우기").map((c) => c.rule ?? null)).toEqual(["cup_leave_clear", "cup_after_next"]);
      expect(drinkingEdge(db, r.version)).toEqual({ to: "away", on: CUP_LEAVE_ON });
      db.close();
    } finally {
      await pam.close();
    }
  });

  it("반성 답이 두 번 다 거절이어도 컵 사건이 있으면 코드 습관만으로 저장하고, 그날 반성 기록에 거절을 남긴다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => ({ nonsense: true }), check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      cupDay(db, "2026-11-10", twice);
      const r = await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      expect(drinkingEdge(db, r.version)).toMatchObject({ on: CUP_LEAVE_ON, action: "컵 치우기" });
      const row = db.list({ kinds: ["reflection"], limit: 5 }).at(-1)!;
      expect(row.data).toMatchObject({ ok: true, rejected: expect.any(String) });
      db.close();
    } finally {
      await pam.close();
    }
  });

  it("바로 정리 기억으로 산 날의 반성도 거절이면 그 기억에서 다시 쓰고, 마시는 중의 떠남 화살표는 하나다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => ({ nonsense: true }), check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      cupDay(db, "2026-11-10", twice);
      const first = await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      if (!first.ok) throw new Error(first.error);
      cupDay(db, "2026-11-11", twice);
      const r = await runNight(db, pamClientFor(pam), "2026-11-11", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      const drinking = (db.memoryVersion(r.version)!.memory as FsmMemory).states.find((s) => s.id === "drinking")!;
      expect(drinking.next.filter((e) => e.on === CUP_LEAVE_ON)).toEqual([{ to: "*", on: CUP_LEAVE_ON, action: "컵 치우기" }]);
      db.close();
    } finally {
      await pam.close();
    }
  });
});

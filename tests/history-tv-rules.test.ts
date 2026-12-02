// TV 습관(시나리오 2): 코드가 쓴 시청 종료 뒤 사용자가 리모컨으로 끈 적이 있으면 TV 보는 중 → 자리에 없음 화살표(행동 없음)를 더한다(채택 검사 없음).
// 「TV 끄기」는 FSM 행동이 아니다: 검사 줄(rule tv_off_after_watch)과 반성 화면에만 보인다. TV 명령은 늘 빈 자리 TV 규칙이 낸다.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TV_END_ON, TV_OFF_HABIT, tvCheck, withTvRule, type TvDay } from "../src/brain/history/tv-rules.js";
import { CUP_FSM_MEMORY, CUP_TASKS, checkInput, fsmStep, validateMemory, type FsmMemory } from "../src/brain/decision.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { runNight } from "../src/brain/history/night.js";
import { pamClientFor, startFakePamLlm } from "./helpers/pam.js";
import { CANDIDATES_ASK_THEN_CLEAR, markLeaveAt, oneChunkPerLine, tmp } from "./helpers/night-fakes.js";

const d = (day: string, ends: number[], offs: TvDay["offs"]): TvDay => ({ day, start: 0, end: 86_400, ends, offs });

describe("TV 습관(채택 검사 없음)", () => {
  it("TV ①×2(떠난 뒤 300초 안에 사용자가 리모컨으로 끔) → 습관. 검사 결과에 숫자 칸(n·k·비율·통과)이 없다", () => {
    const r = tvCheck([d("E", [3600, 7200], [{ sec: 3660, by: "resident" }, { sec: 7250, by: "resident" }])]);
    expect(r).toMatchObject({ rule: "tv_off_after_watch", followed: true });
    for (const key of ["n", "k", "unknown", "rate", "passed"]) expect(r).not.toHaveProperty(key);
  });
  it("한 번만 따라와도 습관(횟수 조건 없음), 눈치가 끈 때는 못 봄", () => {
    const r = tvCheck([d("E", [3600], [{ sec: 3660, by: "resident" }]), d("F", [3600], [{ sec: 3603, by: "noonchi" }])]);
    expect(r.followed).toBe(true);
    expect(r.moments.map((m) => m.verdict)).toEqual(["followed", "unseen"]);
  });
  it("사용자가 끈 적이 없으면 습관이 아니다", () => {
    expect(tvCheck([d("F", [3600], [{ sec: 3603, by: "noonchi" }])]).followed).toBe(false);
  });
  it("습관이면 TV 보는 중에 행동 없는 화살표 하나(자리에 없음으로)를 끝에 더하고, 그 기억은 판단 입력 검사를 지난다", () => {
    const m = withTvRule(CUP_FSM_MEMORY, true);
    expect(m.states.find((s) => s.id === "watching_tv")!.next.at(-1)).toEqual({ to: "away", on: TV_END_ON });
    expect(() => validateMemory(m, "fsm")).not.toThrow();
    expect(() => checkInput({ text: "관찰", finalTime: "2026-11-28T10:00:00+09:00", memory: m, memoryKind: "fsm", tasks: [...CUP_TASKS] })).not.toThrow();
    expect(withTvRule(m, true)).toEqual(m);
    expect(withTvRule(CUP_FSM_MEMORY, false)).toEqual(CUP_FSM_MEMORY);
  });
  it("그 화살표를 PAM이 골라도 행동이 없다(TV 끄기 계획이 생기지 않는다)", () => {
    const m = withTvRule(CUP_FSM_MEMORY, true);
    const next = m.states.find((s) => s.id === "watching_tv")!.next.length - 1;
    const step = fsmStep(m, { observation: "o", reasoning: "r", task_index: -1, state: "away", from: "watching_tv", next_index: next });
    expect(step).toMatchObject({ from: "watching_tv", to: "away", on: TV_END_ON, action: null });
    expect(JSON.stringify(m)).not.toContain(TV_OFF_HABIT);
  });
});

describe("밤 반성의 TV 습관", () => {
  const at = (day: string, hms: string) => Date.parse(`${day}T${hms}+09:00`);
  /** 그날 기록 줄 하나와 시청 종료 · 사용자가 리모컨으로 끈 기록. */
  function tvDay(db: HistoryDb, day: string, pairs: [string, string, "resident" | "noonchi"][]) {
    db.add("world", at(day, "19:59:00"), "사람 TV 보는 중", {});
    for (const [end, off, by] of pairs) {
      db.add("household", at(day, end), "TV 시청 관측", { subject: "tv_1", data: { event: "tv_habit", observation: { home: "h", device: "tv_1", kind: "watch_end", atMs: at(day, end), originId: `${day}${end}` } } });
      db.add("device", at(day, off), by === "resident" ? "거실 TV 꺼짐 · 사용자가 끔" : "거실 TV 꺼짐 · 눈치가 끔", { subject: "tv_1", data: { attr: "power", from: "on", to: "off", by } });
    }
  }
  it("시청 종료 뒤 사용자가 두 번 끄면 검사 줄(tv_off_after_watch)을 싣고 TV 보는 중 → 자리에 없음 화살표를 쓰며, 그날 사람이 한 일에 「TV 끄기」 둘", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      tvDay(db, "2026-11-12", [["20:00:00", "20:01:00", "resident"], ["21:00:00", "21:00:30", "resident"]]);
      const r = await runNight(db, pamClientFor(pam), "2026-11-12", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      const tv = r.checks.find((c) => c.rule === "tv_off_after_watch")!;
      expect(tv).toMatchObject({ state: "watching_tv", to: "away", action: TV_OFF_HABIT, on: TV_END_ON });
      for (const key of ["n", "k", "unknown", "rate", "passed"]) expect(tv).not.toHaveProperty(key);
      expect(tv.moments.map((m) => [m.day, m.at, m.verdict])).toEqual([["2026-11-12", "20:00:00", "followed"], ["2026-11-12", "21:00:00", "followed"]]);
      const watching = (db.memoryVersion(r.version)!.memory as FsmMemory).states.find((s) => s.id === "watching_tv")!;
      expect(watching.next.at(-1)).toEqual({ to: "away", on: TV_END_ON });
      const night = (db.list({ kinds: ["reflection"], limit: 5 }).at(-1)!.data as { did?: { action: string; at: string; via: string }[] }).did;
      expect(night).toEqual([{ action: TV_OFF_HABIT, at: "20:01:00", via: "person" }, { action: TV_OFF_HABIT, at: "21:00:30", via: "person" }]);
      db.close();
    } finally {
      await pam.close();
    }
  });
  it("눈치가 끈 밤은 습관이 아니라 화살표를 쓰지 않는다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      tvDay(db, "2026-11-12", [["20:00:00", "20:00:03", "noonchi"], ["21:00:00", "21:00:03", "noonchi"]]);
      const r = await runNight(db, pamClientFor(pam), "2026-11-12", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      expect(r.checks.find((c) => c.rule === "tv_off_after_watch")!.moments.map((m) => m.verdict)).toEqual(["unseen", "unseen"]);
      const watching = (db.memoryVersion(r.version)!.memory as FsmMemory).states.find((s) => s.id === "watching_tv")!;
      expect(watching.next.some((e) => e.on === TV_END_ON)).toBe(false);
      db.close();
    } finally {
      await pam.close();
    }
  });
  it("반성 답이 거절이어도 TV 기록이 있으면 코드 습관으로 저장한다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => ({ nonsense: true }), check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const db = HistoryDb.open(join(tmp(), "noonchi.db"));
      tvDay(db, "2026-11-12", [["20:00:00", "20:01:00", "resident"], ["21:00:00", "21:00:30", "resident"]]);
      const r = await runNight(db, pamClientFor(pam), "2026-11-12", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      const watching = (db.memoryVersion(r.version)!.memory as FsmMemory).states.find((s) => s.id === "watching_tv")!;
      expect(watching.next.at(-1)).toEqual({ to: "away", on: TV_END_ON });
      db.close();
    } finally {
      await pam.close();
    }
  });
});

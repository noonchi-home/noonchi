// 밤 흐름(src/brain/history/night.ts): 덩어리 기록 → 반성(후보 FSM) → 검사 → 시각 찾기(모르는 것만) → 발생 판정 → 로봇 FSM → 한 트랜잭션 저장.
// 채택 검사는 없다(사용자 결정 2026-12-02): 검사를 지난 반성 후보는 따라온 비율·횟수와 상관없이 첫 밤에 판본에 들어간다.
// 발생 판정(반성 화면 「날마다 셈」): 「치워 주세요」 답은 따라온 것, 「그대로 둬요」 답은 안 보였어도 따라오지 않은 것, 로봇이 그 일을 한 구간은 못 봄(사용자 결정 2026-11-18).
// 가짜 PAM LLM(같은 주소 자리)이 덩어리·반성·뜻 검사·시각 찾기에 답한다. 시각은 서울 시간대 HH:MM:SS.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CUP_FSM_MEMORY, type FsmMemory } from "../src/brain/decision.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { answerActions, answerTimes, robotSpans, runNight, type NightResult } from "../src/brain/history/night.js";
import { memoryForDay } from "../src/brain/history/reflect.js";
import { recordBrainLog } from "../src/brain/history/recorder.js";
import { pamClientFor, startFakePamLlm, type MarkView } from "./helpers/pam.js";
import { CANDIDATES_ASK_THEN_CLEAR, LEAVE_ON, markLeaveAt, oneChunkPerLine, tmp } from "./helpers/night-fakes.js";

const t = (s: string) => { const [h, m, x] = s.split(":").map(Number); return h! * 3600 + m! * 60 + x!; };
const at = (day: string, time: string) => Date.parse(`${day}T${time}+09:00`);

type NightCheckRow = { state: string; action: string; on: string; moments: { day: string; at: string; verdict: string }[] };
const verdicts = (c: { moments: { verdict: string }[] } | undefined) => c?.moments.map((m) => m.verdict);
const cupCheck = (checks: readonly NightCheckRow[]) => checks.find((c) => c.state === "drinking" && c.action === "컵 치우기" && c.on === LEAVE_ON);
const NUMBERS = ["n", "k", "unknown", "rate", "passed"];
const clearsOnLeave = (db: HistoryDb, day: string) =>
  (memoryForDay(db, day).memory as FsmMemory).states.find((s) => s.id === "drinking")!.next.some((e) => e.action === "컵 치우기" && e.on === LEAVE_ON);
let n = 0;
/** 마시는 중(07:50) → 떠남(leave, 묻기 판단) → 답(answer: 「치워 주세요」면 말 부탁 판단도). */
function drinkAndLeave(db: HistoryDb, day: string, leave: string): string {
  db.add("detection", at(day, "07:50:00"), "사람 보임");
  db.add("world", at(day, "07:50:04"), "사람 마시는 중");
  db.add("decision", at(day, "07:50:04"), "대기", { subject: `pam-${++n}`, data: { fsm: { state: "drinking", from: null, next_index: -1, to: null, on: null, when: null, action: null, learned: false } } });
  db.add("detection", at(day, leave), "사람 안 보임");
  return `pam-${++n}`;
}
function leaveAndAnswer(db: HistoryDb, day: string, leave: string, answer: string, choice: "clear" | "keep"): void {
  const id = drinkAndLeave(db, day, leave);
  db.add("decision", at(day, leave), "사용자에게 물어보기", { subject: id, data: { fsm: { state: "away", from: "drinking", next_index: 0, to: "*", on: LEAVE_ON, when: null, action: "사용자에게 물어보기", learned: false } } });
  db.add("feedback", at(day, answer), `${choice === "clear" ? "치워 주세요" : "그대로 둬요"} · 질문: 컵을 치울까요?`, { subject: `plan:${id}`, data: { choice, via: "button" } });
  if (choice === "clear") db.add("decision", at(day, answer), "컵 치우기", { subject: `say-${++n}`, data: { source: "speech", via: "answer" } });
}
function leaveAndRobotClears(db: HistoryDb, day: string, leave: string, running: string, finished: string): void {
  const id = drinkAndLeave(db, day, leave);
  db.add("decision", at(day, leave), "컵 치우기", { subject: id, data: { fsm: { state: "away", from: "drinking", next_index: 0, to: "*", on: LEAVE_ON, when: null, action: "컵 치우기", learned: true } } });
  db.add("execution", at(day, running), "실행 중", { subject: `plan:${id}`, data: { state: "running" } });
  db.add("execution", at(day, finished), "완료", { subject: `plan:${id}`, data: { state: "done" } });
}
const fake = () => startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });

describe("밤 흐름: 발생 판정과 판본(채택 검사 없음)", () => {
  it("반성 기록에 덩어리(시각·상태·방)·그날 사람이 한 일·발생마다 판정을 남기고 모델 글은 남기지 않는다", async () => {
    const pam = await startFakePamLlm({
      chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }),
      mark: (v: MarkView) => ({
        candidates: v.candidates.map(([state, candidate]) => ({ state, candidate, times: ["08:00:00"] })),
        actions: v.actions.map((action) => ({ action, times: ["08:01:10"] })), unseen: [],
      }),
    });
    try {
      const db = HistoryDb.open(":memory:");
      const day = "2026-11-10";
      db.add("world", at(day, "07:49:00"), "사람 주방에 있음", { data: { kind: "person_room", room: "kitchen" } });
      drinkAndLeave(db, day, "08:00:00");
      db.add("world", at(day, "08:01:10"), "컵 사라짐");
      expect((await runNight(db, pamClientFor(pam), day, { dir: tmp() })).ok).toBe(true);
      const data = db.list({ kinds: ["reflection"] })[0]!.data as Record<string, any>;
      expect(data.chunks.map((c: Record<string, unknown>) => [c.start, c.state, c.room])).toEqual([
        ["07:49:00", null, "kitchen"], ["07:50:00", null, "kitchen"], ["07:50:04", "drinking", "kitchen"], ["08:00:00", "drinking", "kitchen"], ["08:01:10", "drinking", "kitchen"],
      ]);
      expect(data.chunks.some((c: Record<string, unknown>) => "text" in c)).toBe(false);
      expect(data.did).toEqual([{ action: "컵 치우기", at: "08:01:10", via: "person" }]);
      expect(data.checks[0]).toMatchObject({ state: "drinking", action: "컵 치우기", to: "*",
        moments: [{ day, at: "08:00:00", verdict: "followed", action_at: "08:01:10", via: "person" }] });
      for (const key of NUMBERS) expect(data.checks[0]).not.toHaveProperty(key);
    } finally {
      await pam.close();
    }
  });

  it("「치워 주세요」 답은 따라온 것으로 판정하고, 반성 후보는 첫 밤에 바로 로봇 FSM에 들어간다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "clear");   // 08:00 떠남, 08:01:30 「치워 주세요」
      const first = await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      expect(first).not.toHaveProperty("passed");
      if (!first.ok) throw new Error(first.error);
      expect(cupCheck(first.checks)?.moments).toEqual([{ day: "2026-11-10", at: "08:00:00", verdict: "followed", action_at: "08:01:30", via: "answer" }]);
      // 반성 답은 후보 FSM 종류로 받아 정상 후보 rules가 답 오류 없이 판본까지 간다(Codex 2966378 P2)
      expect(pam.bodies.filter((b) => b.role === "reflect").every((b) => b.memory_kind === "fsm_candidates")).toBe(true);
      expect(clearsOnLeave(db, "2026-11-11")).toBe(true);
    } finally {
      await pam.close();
    }
  });

  it("따라온 적이 없는 후보(「그대로 둬요」 답뿐)도 첫 밤에 로봇 FSM에 들어간다: 따라온 비율·본 횟수·p-value 조건이 없다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "keep");
      const r = await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      expect(verdicts(cupCheck(r.checks))).toEqual(["answered_no"]);
      expect(clearsOnLeave(db, "2026-11-11")).toBe(true);
    } finally {
      await pam.close();
    }
  });

  it("로봇이 바로 치운 날(사람이 하지도 답하지도 않음)은 못 봄이고 그 화살표는 이어진다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      for (const d of ["2026-11-10", "2026-11-11"]) leaveAndAnswer(db, d, "08:00:00", "08:01:30", "clear");
      leaveAndRobotClears(db, "2026-11-12", "08:00:00", "08:00:03", "08:01:40");   // 08:00 떠남, 08:00:03 로봇 컵 치우기 running, 08:01:40 done, 답 없음
      await runNight(db, pamClientFor(pam), "2026-11-10", { dir });
      await runNight(db, pamClientFor(pam), "2026-11-11", { dir });
      const third = await runNight(db, pamClientFor(pam), "2026-11-12", { dir });
      expect(robotSpans(db, "2026-11-12", "컵 치우기")).toEqual([[t("08:00:03"), t("08:01:40")]]);
      if (!third.ok) throw new Error(third.error);
      expect(verdicts(cupCheck(third.checks))).toEqual(["followed", "followed", "unseen"]);
      expect(clearsOnLeave(db, "2026-11-13")).toBe(true);
    } finally {
      await pam.close();
    }
  });

  // Codex(b5da6c36) P2: 화살표 없는 PAM 답을 미리 세운 목표의 트리거로 시작한 실행도 로봇이 한 구간이다(판단 기록에 목표 행동이 남는다)
  it("목표 트리거로 시작한 판단(goal, 화살표 없음)도 판단 기록 글이 그 행동이라 robotSpans가 그 실행을 찾는다", () => {
    const db = HistoryDb.open(":memory:");
    const day = "2026-11-12";
    recordBrainLog(db, {
      type: "decision", at_ms: at(day, "08:00:01"), id: "pam-9", seq: 9, text_sent: "t", status: "valid", prediction: { observation: "o", reasoning: "r", task_index: -1 },
      action: "컵 치우기", goal: true, fsm: { state: "away", from: null, next_index: -1, to: null, on: null, when: null, action: null, learned: false }, memory_version: 1,
      world: { objects: [], person_visible: false, vlm_missing: 0, yolo_missing: 0 },
    });
    recordBrainLog(db, { type: "execution", at_ms: at(day, "08:00:03"), plan_id: "plan:pam-9", state: "running", text: "실행 중" });
    recordBrainLog(db, { type: "execution", at_ms: at(day, "08:01:40"), plan_id: "plan:pam-9", state: "done", text: "완료" });
    expect(db.list({ day, kinds: ["decision"] }).map((r) => [r.text, (r.data as { goal?: true }).goal])).toEqual([["컵 치우기", true]]);
    expect(robotSpans(db, day, "컵 치우기")).toEqual([[t("08:00:03"), t("08:01:40")]]);
  });

  // Codex(1b07d3e2 P2): 로봇 실행 구간을 안 보인 구간에 더해도, 그 안에서 사람이 폰 명령대로 한 행동을 시각 찾기가 행동으로 표시하면 checkCandidate가 먼저 따라온 것으로 셌다
  it("로봇이 그 일을 한 구간 안의 행동 표시(폰 명령대로 사람이 컵을 옮김)는 따라온 것으로 판정하지 않는다(로봇이 한 때는 못 봄, 사용자 결정)", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR,
      mark: (v) => ({ ...markLeaveAt("08:00:00")(v), actions: v.actions.map((action) => ({ action, times: v.lines.some((l) => l.startsWith("08:00:30")) ? ["08:00:30"] : [] })) }) });
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      for (const d of ["2026-11-10", "2026-11-11"]) leaveAndAnswer(db, d, "08:00:00", "08:01:30", "clear");
      leaveAndRobotClears(db, "2026-11-12", "08:00:00", "08:00:03", "08:01:40");
      db.add("world", at("2026-11-12", "08:00:30"), "컵 손에 있음");   // 로봇 명령대로 사람이 컵을 들고 감
      for (const d of ["2026-11-10", "2026-11-11", "2026-11-12"]) await runNight(db, pamClientFor(pam), d, { dir });
      const third = JSON.parse(readFileSync(join(dir, "marks-2026-11-12.json"), "utf8")) as { actions: Record<string, string[]> };
      expect(third.actions["컵 치우기"]).toEqual(["08:00:30"]);
      const last = db.list({ kinds: ["reflection"], latest: true, limit: 1 })[0]!.data as { checks: NightCheckRow[] };
      expect(verdicts(cupCheck(last.checks))).toEqual(["followed", "followed", "unseen"]);
    } finally {
      await pam.close();
    }
  });

  // Codex(1b07d3e2 P2): 안 보인 구간 끝(마지막 안 보인 줄)을 반열린 구간 끝으로 그대로 써, 「사람 안 보임」 한 줄뿐이면 빈 구간이 돼 못 봄을 따라오지 않은 것으로 셌다.
  // 석준 님 daily_run.py는 끝에 줄 간격(step)을 더한다: 이 집 기록은 바뀔 때만 줄이 생기므로 다음 줄까지(없으면 그날 끝까지)가 안 보인 구간이다
  it("안 보인 구간은 다음 기록 줄까지(마지막 줄이면 그날 끝까지) 이어진다: 「사람 안 보임」 한 줄뿐인 구간에 걸린 후보 창도 못 봄이다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR,
      mark: (v) => ({ ...markLeaveAt("08:00:00")(v), unseen: v.lines.some((l) => l.startsWith("08:00:00")) ? [{ start: "08:00:00", end: "08:00:00" }] : [] }) });
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      drinkAndLeave(db, "2026-11-10", "08:00:00");
      db.add("detection", at("2026-11-10", "09:00:00"), "사람 보임");   // 한 시간 뒤 돌아옴
      drinkAndLeave(db, "2026-11-11", "08:00:00");                      // 떠난 줄이 그날 마지막 줄
      for (const d of ["2026-11-10", "2026-11-11"]) await runNight(db, pamClientFor(pam), d, { dir });
      const last = db.list({ kinds: ["reflection"], latest: true, limit: 1 })[0]!.data as { checks: NightCheckRow[] };
      expect(verdicts(cupCheck(last.checks))).toEqual(["unseen", "unseen"]);
    } finally {
      await pam.close();
    }
  });

  // Codex(1b07d3e2 P2): 시각 찾기 사본에 기록 범위 표시가 없어, 23:30 반성 뒤 더해진 같은 날 기록은 다음 밤에도 사본 때문에 건너뛰어 셈에서 빠졌다
  it("시각 찾기 사본을 만든 뒤 그날 기록이 늘면 다음 밤에 그날을 다시 묻고 늘어난 기록도 판정한다", async () => {
    const leaves = (v: MarkView) => v.lines.filter((l) => l.endsWith("| 사람 안 보임")).map((l) => l.substring(0, 8));
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR,
      mark: (v) => ({ candidates: v.candidates.map(([state, candidate]) => ({ state, candidate, times: leaves(v) })), actions: v.actions.map((action) => ({ action, times: [] })), unseen: [] }) });
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "clear");
      await runNight(db, pamClientFor(pam), "2026-11-10", { dir });
      leaveAndAnswer(db, "2026-11-10", "23:40:00", "23:41:30", "clear");   // 23:30 반성 뒤 더해진 같은 날 기록
      leaveAndAnswer(db, "2026-11-11", "08:00:00", "08:01:30", "clear");
      const second = await runNight(db, pamClientFor(pam), "2026-11-11", { dir });
      const marks = pam.bodies.filter((b): b is MarkView => b.role === "mark");
      expect(marks.map((m) => leaves(m))).toEqual([["08:00:00"], ["08:00:00", "23:40:00"], ["08:00:00"]]);
      if (!second.ok) throw new Error(second.error);
      expect(verdicts(cupCheck(second.checks))).toEqual(["followed", "followed", "followed"]);
    } finally {
      await pam.close();
    }
  });

  // Codex(1b07d3e2 P2): 시각 찾기가 실패하면(답 틀림·문맥 한도) 밤 흐름 전체가 실패하고, 다음 밤에도 같은 날을 다시 물어 계속 실패했다
  it("한 날의 시각 찾기가 실패하면 그날만 판정에서 빼고 밤 흐름을 잇는다. 그날 사본은 남기지 않아 다음 밤에 다시 묻는다", async () => {
    let calls = 0;
    const good = markLeaveAt("08:00:00");
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, mark: (v) => (++calls === 1 ? "{}" : good(v)) });
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      const logged: string[] = [];
      for (const d of ["2026-11-10", "2026-11-11"]) leaveAndAnswer(db, d, "08:00:00", "08:01:30", "clear");
      const first = await runNight(db, pamClientFor(pam), "2026-11-10", { dir, log: (l) => logged.push(l) });
      if (!first.ok) throw new Error(first.error);
      expect(verdicts(cupCheck(first.checks))).toEqual([]);
      expect(clearsOnLeave(db, "2026-11-11")).toBe(true);
      expect(logged.some((l) => l.includes("2026-11-10") && l.includes("시각 찾기"))).toBe(true);
      const second = await runNight(db, pamClientFor(pam), "2026-11-11", { dir });
      expect(calls).toBe(3);   // 둘째 밤: 11-10을 다시 묻고 11-11을 묻는다
      if (!second.ok) throw new Error(second.error);
      expect(verdicts(cupCheck(second.checks))).toEqual(["followed", "followed"]);
    } finally {
      await pam.close();
    }
  });

  it("「그대로 둬요」 답은 사람이 떠나 안 보였어도 따라오지 않은 것으로 판정한다: 치워·둬요·둬요·치워여도 후보는 판본에 남는다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      const days = ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"];
      (["clear", "keep", "keep", "clear"] as const).forEach((a, i) => leaveAndAnswer(db, days[i]!, "08:00:00", "08:01:30", a));
      let last: NightResult | null = null;
      for (const d of days) last = await runNight(db, pamClientFor(pam), d, { dir });
      if (!last!.ok) throw new Error(last!.error);
      expect(verdicts(cupCheck(last!.checks))).toEqual(["followed", "answered_no", "answered_no", "followed"]);
      expect(clearsOnLeave(db, "2026-11-14")).toBe(true);
    } finally {
      await pam.close();
    }
  });

  it("후보 판본(fsm_candidates)은 실행 기억으로 뽑히지 않는다: 밤 흐름이 후보를 로봇 FSM과 함께 저장해도 다음 날 판단 기억·/api/memory/day·가장 새 판본은 로봇 FSM이다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "clear");
      await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      const uses = db.memoryFor("2026-11-11")!;
      expect(uses.kind).toBe("fsm");
      expect(db.memoryVersion(db.latestMemoryVersion()!)!.kind).toBe("fsm");
      expect(db.candidatesFor("2026-11-11")!.kind).toBe("fsm_candidates");
      expect(() => db.pinMemory("2026-11-11", db.candidatesFor("2026-11-11")!.version)).toThrow(/not an execution memory/);
    } finally {
      await pam.close();
    }
  });

  it("밤 저장은 하나로 한다: 로봇 판본 뒤 후보 판본 저장이 실패하면 둘 다 없고 다음 날은 전날 기억, 반성 기록은 실패다. 사본 쓰기가 실패해도 기억과 반성 기록 checks는 남고, 검사 결과 사본(check-<날>.json)은 없다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      for (const d of ["2026-11-10", "2026-11-11"]) leaveAndAnswer(db, d, "08:00:00", "08:01:30", "clear");
      await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() });
      const before = db.memoryFor("2026-11-12")!.version;
      const save = db.saveMemory.bind(db);
      db.saveMemory = (m) => { if (m.kind === "fsm_candidates") throw new Error("disk full"); return save(m); };
      const failed = await runNight(db, pamClientFor(pam), "2026-11-11", { dir: tmp() });
      expect(failed.ok).toBe(false);
      expect(db.memoryFor("2026-11-12")!.version).toBe(before);
      expect(db.list({ kinds: ["reflection"], latest: true, limit: 1 })[0]).toMatchObject({ data: { ok: false } });
      db.saveMemory = save;
      const dir = tmp();
      const ok = await runNight(db, pamClientFor(pam), "2026-11-11", { dir, writeFile: () => { throw new Error("disk full"); } });
      expect(ok.ok).toBe(true);
      expect(db.memoryFor("2026-11-12")!.version).toBeGreaterThan(before);
      expect(existsSync(join(dir, "marks-2026-11-11.json"))).toBe(false);
      expect(db.list({ kinds: ["reflection"], limit: 5 }).at(-1)!.data).toMatchObject({ ok: true, checks: expect.arrayContaining([expect.objectContaining({ action: "컵 치우기" })]) });
      const kept = tmp();
      expect((await runNight(db, pamClientFor(pam), "2026-11-11", { dir: kept })).ok).toBe(true);
      expect(existsSync(join(kept, "marks-2026-11-11.json"))).toBe(true);
      expect(existsSync(join(kept, "check-2026-11-11.json"))).toBe(false);
    } finally {
      await pam.close();
    }
  });

  // Codex(1b07d3e2 P3): 밤 흐름이 여러 번 부른 PAM 사용량을 덮어써 마지막 호출 비용만 남았다
  it("반성 기록 사용량은 그 밤에 부른 PAM 호출(덩어리·반성·뜻 검사·시각 찾기)을 모두 더한 것이다", async () => {
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, mark: markLeaveAt("08:00:00"),
      usage: { chunk: { prompt_tokens: 10, completion_tokens: 1 }, reflect: { prompt_tokens: 20, completion_tokens: 2 }, check: { prompt_tokens: 30, completion_tokens: 3 }, mark: { prompt_tokens: 40, completion_tokens: 4 } } });
    try {
      const db = HistoryDb.open(":memory:");
      leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "clear");
      expect((await runNight(db, pamClientFor(pam), "2026-11-10", { dir: tmp() })).ok).toBe(true);
      expect(pam.calls).toEqual(["chunk", "reflect", "check", "mark"]);
      expect(db.list({ kinds: ["reflection"], latest: true, limit: 1 })[0]!.data).toMatchObject({ usage: { prompt: 100, completion: 10, cached: 0 } });
    } finally {
      await pam.close();
    }
  });

  it("「두세요」 답은 행동이 아니고 답한 때로만 남는다(따라오지 않은 것)", () => {
    const db = HistoryDb.open(":memory:");
    leaveAndAnswer(db, "2026-11-10", "08:00:00", "08:01:30", "keep");
    expect(answerActions(db, "2026-11-10")).toEqual([]);
    expect(answerTimes(db, "2026-11-10", "컵 치우기")).toEqual([t("08:01:30")]);   // 답은 본 것: 떠나서 안 보였어도 판정한다
    leaveAndAnswer(db, "2026-11-11", "08:00:00", "08:01:30", "clear");
    expect(answerActions(db, "2026-11-11")).toEqual([{ action: "컵 치우기", times: [t("08:01:30")] }]);
  });

  it("시각 찾기는 날마다 모르는 (상태, 후보)·행동만 묻고, 덩어리 기록에 사람 상태가 붙는다. 시각 찾기 결과는 그날 사본으로 남는다", async () => {
    const pam = await fake();
    try {
      const db = HistoryDb.open(":memory:");
      const dir = tmp();
      for (const d of ["2026-11-10", "2026-11-11"]) leaveAndAnswer(db, d, "08:00:00", "08:01:30", "clear");
      await runNight(db, pamClientFor(pam), "2026-11-10", { dir });
      await runNight(db, pamClientFor(pam), "2026-11-11", { dir });
      const marks = pam.bodies.filter((b): b is MarkView => b.role === "mark");
      // 첫 밤에 11-10을 물었고, 둘째 밤에는 11-11만 묻는다(11-10은 사본에 있다)
      expect(marks).toHaveLength(2);
      expect(marks.map((m) => m.candidates)).toEqual([[["drinking", LEAVE_ON]], [["drinking", LEAVE_ON]]]);
      expect(JSON.parse(readFileSync(join(dir, "marks-2026-11-10.json"), "utf8"))).toMatchObject({ day: "2026-11-10", actions: { "컵 치우기": [] } });
      // 반성 입력은 사람 상태가 붙은 덩어리 기록이다
      const reflected = pam.bodies.filter((b) => b.role === "reflect").at(-1)!;
      expect(reflected.observation_text).toContain("07:50:04~07:50:04 [drinking] 사람 마시는 중");
      expect(reflected.observation_text).toContain("08:00:00~08:00:00 [away] 사람 안 보임");
      // 반성 입력에 지난 검사 결과 줄(후보마다 n·k·통과)이 없다
      expect(reflected.action_summary).not.toMatch(/Check results:|n=\d+ k=\d+/);
    } finally {
      await pam.close();
    }
  });
});

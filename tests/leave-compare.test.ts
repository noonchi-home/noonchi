// 판단 비교(③ 바로 정리 판본과 ⑤ 다음 활동 관찰 판본의 실제 판단 기록): 그날 첫 컵 떠남 뒤 첫 선택, 쓴 판본의 적용일, 그 사이 반성이 더한 관찰.
// 촬영 전 TV 확인: 그 시스템 날 TV 전원 기록 줄마다 바꾼 쪽(사용자 리모컨 · TV 규칙 · FSM 판단 계획).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryDb } from "../src/brain/history/db.js";
import { CUP_LEAVE_ON, CUP_NEXT_ON, withCupRule } from "../src/brain/history/cup-rules.js";
import { CUP_FSM_MEMORY } from "../src/brain/decision.js";
import { leaveChoice, leaveCompare, tvCheck } from "../src/server/home/leave.js";
import { fetchRetry } from "../src/shared/net.js";
import { startServer, type RunningServer } from "../src/server/start.js";

const at = (day: string, hms: string) => Date.parse(`${day}T${hms}+09:00`);
const cup = (db: HistoryDb, day: string, hms: string, kind: string, by?: string) => db.add("household", at(day, hms), "컵 사용 관측", {
  subject: "cup_1", data: { event: "cup_observation", observation: { home: "h", cup: "cup_1", surface: "t", atMs: at(day, hms), originId: `${day} ${hms}`, kind, ...(by ? { by } : {}) } },
});
const decide = (db: HistoryDb, day: string, hms: string, text: string, data: Record<string, unknown>) => db.add("decision", at(day, hms), text, { data });

/** ③ 날(11-29, 바로 정리 판본 v1)과 ⑤ 날(11-30, 다음 활동 관찰 판본 v2), 11-29 밤 반성이 더한 반례 둘. */
function seed(db: HistoryDb) {
  const v1 = db.saveMemory({ kind: "fsm", memory: withCupRule(CUP_FSM_MEMORY, "cup_leave_clear"), day: "2026-11-27", appliesDay: "2026-11-28", source: "synthetic" });
  const v2 = db.saveMemory({ kind: "fsm", memory: withCupRule(CUP_FSM_MEMORY, "cup_after_next"), day: "2026-11-29", appliesDay: "2026-11-30", source: "synthetic" });
  cup(db, "2026-11-29", "10:00:00", "cup_left");
  decide(db, "2026-11-29", "10:00:02", "컵 치우기", { fsm: { from: "drinking", to: "*", on: CUP_LEAVE_ON, action: "컵 치우기", next_index: 0, learned: true }, action: "컵 치우기", memory_version: v1 });
  cup(db, "2026-11-29", "10:03:00", "put_away", "assistance");
  cup(db, "2026-11-29", "10:04:00", "missed");
  cup(db, "2026-11-30", "10:00:00", "cup_left");
  decide(db, "2026-11-30", "10:00:02", "대기", { fsm: { from: "drinking", to: "away", on: CUP_LEAVE_ON, action: null, next_index: 0, learned: true }, action: null, memory_version: v2 });
  cup(db, "2026-11-30", "10:02:00", "reused");
  db.add("reflection", at("2026-11-29", "23:00:00"), "반성", { data: { day: "2026-11-29", ok: true, checks: [{ state: "drinking", to: "*", action: "컵 치우기", rule: "cup_leave_clear", n: 4, k: 2, unknown: 1, rate: 0.5, p_value: 0.0006, passed: false,
    moments: [{ day: "2026-11-28", at: "09:00:00", verdict: "followed", action_at: "09:00:40", via: "person", outcome: "put_away" },
      { day: "2026-11-29", at: "10:00:00", verdict: "not_followed", action_at: null, via: null, outcome: "missed" }, { day: "2026-11-29", at: "11:00:00", verdict: "not_followed", action_at: null, via: null, outcome: "reused" }] }] } });
  return { v1, v2 };
}

describe("판단 비교", () => {
  it("첫 선택이 컵 정리 시작에서 다음 활동 관찰로 바뀌고, 바뀐 판본 적용일과 더한 관찰 둘을 낸다", () => {
    const db = HistoryDb.open(":memory:");
    const { v1, v2 } = seed(db);
    const c = leaveCompare(db, "2026-11-29", "2026-11-30");
    expect(c.from).toEqual({ day: "2026-11-29", at_ms: at("2026-11-29", "10:00:00"), first: "clear", rule: "cup_leave_clear", version: v1, since_day: "2026-11-28", outcome: "missed" });
    expect(c.to).toEqual({ day: "2026-11-30", at_ms: at("2026-11-30", "10:00:00"), first: "observe", rule: "cup_after_next", version: v2, since_day: "2026-11-30", outcome: "reused" });
    expect(c.added).toEqual([{ day: "2026-11-29", at: "10:00:00", outcome: "missed" }, { day: "2026-11-29", at: "11:00:00", outcome: "reused" }]);
    expect(c.changed_on).toBe("2026-11-30");
    expect(JSON.stringify(c)).not.toContain(CUP_LEAVE_ON);
    expect(JSON.stringify(c)).not.toContain(CUP_NEXT_ON);
  });

  it("날 목록은 컵 떠남이 있는 시스템 날이고, from이 없으면 to 전 날 가운데 첫 선택이 컵 정리 시작인 가장 늦은 날이다", () => {
    const db = HistoryDb.open(":memory:");
    seed(db);
    cup(db, "2026-11-28", "09:00:00", "cup_left");
    decide(db, "2026-11-28", "09:00:01", "컵 치우기", { fsm: { from: "drinking", to: "*", on: CUP_LEAVE_ON, action: "컵 치우기", next_index: 0, learned: true }, action: "컵 치우기", memory_version: 1 });
    db.add("world", at("2026-11-27", "09:00:00"), "사람 보임");
    const c = leaveCompare(db, null, "2026-11-30");
    expect(c.days).toEqual(["2026-11-28", "2026-11-29", "2026-11-30"]);
    expect(c.from?.day).toBe("2026-11-29");
    expect(leaveCompare(db, null, "2026-11-29").from?.day).toBe("2026-11-28");
    expect(leaveCompare(db, null, "2026-11-28").from).toBeNull();
  });

  it("미리 세운 목표가 낸 컵 치우기 판단(화살표 없는 답)도 컵 정리 시작이고 그 판본의 바로 정리 규칙을 싣는다", () => {
    const db = HistoryDb.open(":memory:");
    const v = db.saveMemory({ kind: "fsm", memory: withCupRule(CUP_FSM_MEMORY, "cup_leave_clear"), day: "2026-11-27", appliesDay: "2026-11-28", source: "synthetic" });
    cup(db, "2026-11-29", "10:00:00", "cup_left");
    decide(db, "2026-11-29", "10:00:03", "컵 치우기", { fsm: { from: "drinking", to: null, on: null, action: null, next_index: -1, learned: false }, goal: true, action: "컵 치우기", memory_version: v });
    expect(leaveChoice(db, "2026-11-29")).toMatchObject({ first: "clear", rule: "cup_leave_clear", version: v });
    expect(leaveChoice(db, "2026-12-02")).toBeNull();
  });

  it("판단 없이 목표가 확인 중이 되면 다음 활동 관찰(사용 뒤 정리 규칙)이고, 판본은 그날 고정한 판본, 없으면 그날 쓸 수 있는 판본이다", () => {
    const db = HistoryDb.open(":memory:");
    const v1 = db.saveMemory({ kind: "fsm", memory: withCupRule(CUP_FSM_MEMORY, "cup_leave_clear"), day: "2026-11-27", appliesDay: "2026-11-28", source: "synthetic" });
    const v2 = db.saveMemory({ kind: "fsm", memory: withCupRule(CUP_FSM_MEMORY, "cup_after_next"), day: "2026-11-29", appliesDay: "2026-11-30", source: "synthetic" });
    const checking = (day: string) => {
      cup(db, day, "10:00:00", "cup_left");
      db.add("goal", at(day, "10:00:05"), "다음 활동을 확인해요", { subject: "goal-1", data: { status: "checking", object: "cup_1" } });
    };
    checking("2026-11-30");
    checking("2026-12-01");
    db.pinMemory("2026-12-01", v1);
    expect(leaveChoice(db, "2026-11-30")).toMatchObject({ first: "observe", rule: "cup_after_next", version: v2, since_day: "2026-11-30" });
    expect(leaveChoice(db, "2026-12-01")).toMatchObject({ first: "observe", rule: "cup_after_next", version: v1, since_day: "2026-11-28" });
  });

  it("같은 상태로 가는 판단(마시는 중 → 마시는 중 물 채우기)은 첫 선택이 아니다: 그 뒤 정리 판단이 첫 선택이다", () => {
    const db = HistoryDb.open(":memory:");
    cup(db, "2026-11-29", "10:00:00", "cup_left");
    decide(db, "2026-11-29", "09:59:59", "컵에 물 채워 주기", { fsm: { from: "drinking", to: "drinking", on: "사용자가 컵을 비웠다.", action: "컵에 물 채워 주기", next_index: 0, learned: false }, action: "컵에 물 채워 주기", memory_version: 1 });
    decide(db, "2026-11-29", "10:00:02", "컵 치우기", { fsm: { from: "drinking", to: "*", on: CUP_LEAVE_ON, action: "컵 치우기", next_index: 1, learned: true }, action: "컵 치우기", memory_version: 1 });
    expect(leaveChoice(db, "2026-11-29")).toMatchObject({ first: "clear", rule: "cup_leave_clear" });
  });

  it("컵 떠남 2초 전부터 15초 뒤까지의 판단만 첫 선택으로 보고, 그 밖이면 선택 없음이다", () => {
    const db = HistoryDb.open(":memory:");
    cup(db, "2026-11-29", "10:00:00", "cup_left");
    decide(db, "2026-11-29", "10:00:16", "컵 치우기", { fsm: { from: "drinking", to: "*", on: CUP_LEAVE_ON, action: "컵 치우기", next_index: 0, learned: true }, action: "컵 치우기", memory_version: 1 });
    expect(leaveChoice(db, "2026-11-29")).toMatchObject({ first: "none", rule: null, version: null });
  });
});

describe("촬영 전 TV 확인", () => {
  it("그 시스템 날 TV 전원 줄마다 바꾼 쪽을 사용자 리모컨 · TV 규칙 · FSM 판단 계획 · 모름으로 낸다(다른 가전 · 다른 날 · 전원 아닌 속성은 뺀다)", () => {
    const db = HistoryDb.open(":memory:");
    const power = (hms: string, to: string, extra: Record<string, unknown> = {}, subject = "tv_1", day = "2026-11-29") =>
      db.add("device", at(day, hms), "TV 바뀜", { subject, data: { attr: "power", from: to === "on" ? "off" : "on", to, ...extra } });
    power("21:00:00", "on", { by: "resident" });
    power("21:10:00", "off", { by: "noonchi", command_id: "tv:3" });
    power("21:20:00", "on");
    power("21:30:00", "off", { by: "noonchi", command_id: "plan:pam-9" });
    power("21:40:00", "off", { by: "resident" }, "lamp_1");
    power("09:00:00", "off", { by: "resident" }, "tv_1", "2026-11-30");
    db.add("device", at("2026-11-29", "21:50:00"), "TV 소리", { subject: "tv_1", data: { attr: "volume", from: 1, to: 2 } });
    expect(tvCheck(db, "2026-11-29", ["tv_1"])).toEqual({ ok: true, day: "2026-11-29", rows: [
      { at_ms: at("2026-11-29", "21:00:00"), device: "tv_1", power: "on", by: "resident", command_id: null },
      { at_ms: at("2026-11-29", "21:10:00"), device: "tv_1", power: "off", by: "tv_rule", command_id: "tv:3" },
      { at_ms: at("2026-11-29", "21:20:00"), device: "tv_1", power: "on", by: "unknown", command_id: null },
      { at_ms: at("2026-11-29", "21:30:00"), device: "tv_1", power: "off", by: "plan", command_id: "plan:pam-9" },
    ] });
  });
});

describe("판단 비교 · TV 확인 API", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.close(); srv = undefined; });
  const get = async (path: string) => {
    const r = await fetchRetry(`${srv!.url}${path}`);
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  it("GET /api/leave-compare는 to(YYYY-MM-DD)가 꼭 있고 from은 고를 수 있으며, GET /api/tv-check는 day가 꼭 있다", async () => {
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: mkdtempSync(join(tmpdir(), "rt-")) }, log: () => {} });
    expect((await get("/api/leave-compare")).status).toBe(400);
    expect((await get("/api/leave-compare?to=어제")).status).toBe(400);
    expect((await get("/api/leave-compare?from=2026-13-01&to=2026-11-30")).status).toBe(400);
    expect((await get("/api/leave-compare?to=2026-11-30")).json).toEqual({ ok: true, from: null, to: null, added: [], changed_on: null, days: [] });
    expect((await get("/api/leave-compare?from=2026-11-29&to=2026-11-30")).status).toBe(200);
    expect((await get("/api/tv-check")).status).toBe(400);
    expect((await get("/api/tv-check?day=2026-11-29")).json).toEqual({ ok: true, day: "2026-11-29", rows: [] });
  });
});

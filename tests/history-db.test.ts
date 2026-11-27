// 기록 DB(src/brain/history/db.ts): 런타임 볼륨의 SQLite 파일 하나. WAL, 잠금 대기 5초. 한 시간축 표(events)와 기록기(src/brain/history/recorder.ts).
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { BrainLog } from "../src/contract/events.js";
import type { PlanView } from "../src/contract/plan.js";
import type { ControlMode } from "../src/contract/setup.js";
import type { DeviceState } from "../src/contract/devices.js";
import { HISTORY_KINDS, HistoryDb, historyTzMinutes, type HistoryKind } from "../src/brain/history/db.js";
import { attachRecorder, type DeviceNote } from "../src/brain/history/recorder.js";
import { daySummary } from "../src/brain/history/summary.js";
import { CUP_FSM_MEMORY } from "../src/brain/decision.js";
import { candidateFsmOf } from "../src/brain/pam/adopt.js";
import { machineWrites } from "../src/record/machines.js";
import type { CupEvent } from "../src/contract/cup.js";
import type { TvHabitEvent } from "../src/contract/tv-habit.js";

describe("기록 DB", () => {
  it("폴더를 만들고 WAL·잠금 대기 5초·쓰기마다 디스크 동기화(FULL)로 연다", () => {
    const path = join(mkdtempSync(join(tmpdir(), "db-")), "a", "noonchi.db");
    const h = HistoryDb.open(path);
    try {
      expect(existsSync(path)).toBe(true);
      expect(h.ok()).toBe(true);
      expect(h.db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(h.db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
      // 기억·컵 답 같은 쓰기는 정전에도 남아야 한다: 기본은 FULL이다.
      expect(h.db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
      // 시간축 한 줄(add)만 동기화 없이 넣고(엔진 프레임 → 집 상태 지연, tests/latency-world.test.ts) 끝나면 FULL로 돌아온다.
      h.add("vlm", 1, "한 줄");
      expect(h.db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
      h.cupAnswers.remember("home", "resident", true);
      expect(h.cupAnswers.allowDiscard("home", "resident")).toBe(true);
    } finally {
      h.close();
    }
  });

  it("연 뒤 첫 줄부터 시간축 줄은 NORMAL로 넣는다", () => {
    // 구조를 바꾸지 않고 본다(트리거를 만들면 준비해 둔 문장이 다시 준비되어 실제와 다르게 돈다): 시간축 INSERT가 실행되기 직전의 설정을 읽는다.
    const proto = DatabaseSync.prototype;
    const prepare = proto.prepare;
    const seen: number[] = [];
    let h: HistoryDb | undefined;
    try {
      proto.prepare = function (this: DatabaseSync, sql: string) {
        const st = prepare.call(this, sql);
        if (!sql.startsWith("INSERT INTO events")) return st;
        return new Proxy(st, {
          get: (t, k) => k === "run"
            ? (...a: Parameters<typeof t.run>) => { seen.push((prepare.call(this, "PRAGMA synchronous").get() as { synchronous: number }).synchronous); return t.run(...a); }
            : typeof Reflect.get(t, k) === "function" ? (Reflect.get(t, k) as (...x: unknown[]) => unknown).bind(t) : Reflect.get(t, k),
        });
      } as typeof prepare;
      h = HistoryDb.open(join(mkdtempSync(join(tmpdir(), "db-")), "sync.db"));
      h.add("vlm", 1, "첫 줄");
      h.add("vlm", 2, "둘째 줄");
      h.add("vlm", 3, "셋째 줄");
      expect(seen).toEqual([1, 1, 1]);
      expect(h.db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
    } finally {
      proto.prepare = prepare;   // 열기가 실패해도 다음 시험에 감싼 prepare가 남지 않게 먼저 되돌린다
      h?.close();
    }
  });

  it("닫은 뒤에는 ok()가 false다", () => {
    const h = HistoryDb.open(":memory:");
    h.close();
    expect(h.ok()).toBe(false);
  });

  it("한 시간축에 종류별로 쌓고 하루·종류·시각으로 꺼낸다", () => {
    const db = HistoryDb.open(":memory:");
    const t = Date.UTC(2026, 10, 7, 12); // 서울 21:00
    db.add("detection", t, "컵 보임", { subject: "cup_1" });
    db.add("decision", t + 1000, "대기", { data: { task_index: -1 } });
    db.add("vlm", Date.UTC(2026, 10, 7, 15), "다음 날 서울 0시");
    expect(db.dayOf(t)).toBe("2026-11-07");
    expect(db.dayOf(Date.UTC(2026, 10, 7, 15))).toBe("2026-11-08");
    expect(db.list({ day: "2026-11-07" }).map((r) => r.kind)).toEqual(["detection", "decision"]);
    expect(db.list({ kinds: ["decision"] })[0]).toMatchObject({ day: "2026-11-07", subject: null, text: "대기", data: { task_index: -1 } });
    expect(db.list({ since: t + 1, until: t + 1000 }).map((r) => r.kind)).toEqual(["decision"]);
    expect(db.list({ limit: 1 }).map((r) => r.text)).toEqual(["컵 보임"]);
    expect(db.list({ kinds: ["detection"] })[0]).toMatchObject({ subject: "cup_1", data: null });
  });

  it("같은 시각이면 넣은 순으로 꺼낸다(latest도 같은 순)", () => {
    const db = HistoryDb.open(":memory:");
    const t = Date.UTC(2026, 10, 7, 12);
    for (const [i, kind] of (["yolo", "device", "mode", "decision"] as HistoryKind[]).entries()) db.add(kind, t, String(i + 1));
    const q = { day: "2026-11-07", kinds: ["yolo", "device", "mode", "decision"] as HistoryKind[] };
    expect(db.list(q).map((r) => r.text)).toEqual(["1", "2", "3", "4"]);
    expect(db.list({ ...q, latest: true, limit: 2 }).map((r) => r.text)).toEqual(["3", "4"]);
    expect(db.list({ latest: true, limit: 3 }).map((r) => r.text)).toEqual(["2", "3", "4"]);
  });

  it("다시 열어도 기록이 남는다", () => {
    const path = join(mkdtempSync(join(tmpdir(), "db-")), "noonchi.db");
    const a = HistoryDb.open(path);
    a.add("feedback", 1, "다 마신 뒤에만 치워 줘");
    a.close();
    const b = HistoryDb.open(path);
    try {
      expect(b.list({}).map((r) => r.text)).toEqual(["다 마신 뒤에만 치워 줘"]);
    } finally {
      b.close();
    }
  });

  it("날짜는 HISTORY_TZ_MINUTES 시간대(기본 540)로 나눈다. 틀린 값이면 시작을 막는다", () => {
    expect(historyTzMinutes({})).toBe(540);
    expect(historyTzMinutes({ HISTORY_TZ_MINUTES: "0" })).toBe(0);
    expect(historyTzMinutes({ HISTORY_TZ_MINUTES: "-300" })).toBe(-300);
    expect(() => historyTzMinutes({ HISTORY_TZ_MINUTES: "9시" })).toThrow(/HISTORY_TZ_MINUTES/);
    expect(() => historyTzMinutes({ HISTORY_TZ_MINUTES: "900" })).toThrow(/HISTORY_TZ_MINUTES/);
    const utc = HistoryDb.open(":memory:", 0);
    expect(utc.offsetMinutes).toBe(0);
    expect(utc.dayOf(Date.UTC(2026, 10, 7, 23))).toBe("2026-11-07");
  });
});

describe("기록기", () => {
  // 시각을 고정한다. 실제 시계를 쓰면 날짜가 지나면서 고정 시각(updatedAt)으로 적는 줄과 순서가 바뀐다
  const NOW = Date.UTC(2026, 10, 7, 11); // 서울 20:00

  function wired() {
    const db = HistoryDb.open(":memory:");
    const subs: {
      device?: (s: DeviceState, o?: DeviceNote) => void; brain?: (l: BrainLog) => void; plan?: (p: PlanView) => void; mode?: (m: ControlMode) => void;
    } = {};
    const stop = attachRecorder(db, {
      onDevice: (cb) => ((subs.device = cb), () => {}), onBrain: (cb) => ((subs.brain = cb), () => {}),
      onPlan: (cb) => ((subs.plan = cb), () => {}), onMode: (cb) => ((subs.mode = cb), () => {}), now: () => NOW,
    });
    return { db, subs, stop };
  }

  it("관찰·판단·계획·모드·가전 변화·연결·멈춤을 받아 적는다(사진은 적지 않는다)", () => {
    const { db, subs } = wired();
    subs.brain!({ type: "observe", at_ms: 1, frame_id: "e1", captured_at_ms: 1, yolo: null, vlm: "컵이 식탁 위" });
    subs.brain!({ type: "observe", at_ms: 1, frame_id: "e1", captured_at_ms: 1, yolo: "컵 0.90", vlm: null }); // YOLO 결과 줄은 적지 않는다
    subs.brain!({ type: "observe", at_ms: 1, frame_id: "e2", captured_at_ms: 1, yolo: null, yolo_missing: "cap", vlm: null, vlm_missing: "cap" });
    subs.brain!({ type: "world_change", at_ms: 2, kind: "appeared", text: "컵 cup_1 보임" });
    subs.brain!({
      type: "decision", at_ms: 3, id: "pam-1", seq: 1, text_sent: "21:00:00 사람 보임", status: "valid", prediction: { observation: "o", reasoning: "r", task_index: -1 }, action: null, memory_version: 1,
      world: { objects: [], person_visible: true, vlm_missing: 0, yolo_missing: 0 }, usage: { model: "gpt-5.4-mini", prompt: 100, completion: 20, cached: 0, cost_usd: 0.000165 },
    });
    subs.brain!({ type: "link", at_ms: 4, target: "pam", up: false, text: "PAM 연결 끊김" });
    subs.brain!({ type: "trigger", at_ms: 5, paused: true, text: "사람이 없어 판단을 멈춤" });
    subs.brain!({ type: "reflection", at_ms: 6, day: "2026-11-07", ok: true, version: 2, applies_day: "2026-11-08", text: "반성 완료" }); // 반성은 runReflection이 적는다
    subs.mode!("live");
    subs.device!({ id: "dishwasher_1", online: true, twin: { running: true }, matter: {}, updatedAt: "2026-11-07T12:00:00.000Z" });
    expect(db.list({}).map((r) => r.kind)).toEqual(["vlm", "yolo", "detection", "pam_text", "decision", "link", "trigger", "mode", "device"]);
    expect(db.list({ kinds: ["yolo"] })[0]).toMatchObject({ subject: "e2", text: "요청이 몰려 YOLO·VLM 분석 없음", data: { yolo_missing: "cap", vlm_missing: "cap" } });
    expect(db.list({ kinds: ["vlm"] })[0]).toMatchObject({ subject: "e1", text: "컵이 식탁 위", data: { captured_at_ms: 1, missing: null } });
    expect(db.list({ kinds: ["pam_text"] })[0]).toMatchObject({ subject: "pam-1", text: "21:00:00 사람 보임" });
    expect(db.list({ kinds: ["decision"] })[0]).toMatchObject({ subject: "pam-1", text: "대기", data: { seq: 1, memory_version: 1, status: "valid", prediction: { task_index: -1 }, usage: { model: "gpt-5.4-mini", prompt: 100, completion: 20, cached: 0, cost_usd: 0.000165 } } });
    expect(db.list({ kinds: ["mode"] })[0]).toMatchObject({ at_ms: NOW, text: "실제 모드", data: { mode: "live" } });
    expect(db.list({ kinds: ["device"] })[0]).toMatchObject({ at_ms: Date.UTC(2026, 10, 7, 12), subject: "dishwasher_1", data: { attr: "running", from: null, to: true } });
    expect(JSON.stringify(db.list({}))).not.toMatch(/jpeg|base64/);
  });

  // 2026-11-18 wide-glass q3: 「계획이 맞지 않아 버림」 줄에 까닭이 없었다({"state":"failed"})
  it("실행 줄은 상태와, 까닭이 있으면 그 까닭(계획 검사의 첫 틀린 단계와 이유)을 data에 적는다", () => {
    const { db, subs } = wired();
    subs.brain!({ type: "execution", at_ms: 1, plan_id: "plan:pam-1", state: "failed", text: "계획이 맞지 않아 버림", reason: "2번 집기: 집을 물건이 없습니다" });
    subs.brain!({ type: "execution", at_ms: 2, plan_id: "plan:pam-2", state: "running", text: "실행 중" });
    expect(db.list({ kinds: ["execution"] }).map((r) => [r.subject, r.data])).toEqual([
      ["plan:pam-1", { state: "failed", reason: "2번 집기: 집을 물건이 없습니다" }], ["plan:pam-2", { state: "running" }],
    ]);
  });

  it("관찰 모드 기록은 look 줄로 대상·글과 까닭·도구·모델 까닭·결과·계획·단계 id를 적고, 하루 요약에는 넣지 않는다", () => {
    const { db, subs } = wired();
    const result = { ok: true as const, frame_id: "e3.c1", captured_at_ms: 6, crop: [120, 90, 240, 180] as [number, number, number, number], frames: 3, found: [], summary: null, vlm: "ok" as const };
    subs.brain!({
      type: "look", at_ms: NOW, trigger: "stalled", target: "sink_1", tool: "look_closer", reason: "싱크대 안을 보려고", text: "싱크대 쪽을 가까이 봄 · 컵 보임", result,
      plan_id: "plan:pam-1", step_id: "plan:pam-1:4",
    });
    subs.brain!({ type: "look", at_ms: NOW + 1, trigger: "unknown_fact", target: null, tool: "wait", reason: "다음 사진을 보려고", text: "기다림", result: null });
    const rows = db.list({ kinds: ["look"] });
    expect(HISTORY_KINDS).toContain("look");
    expect(rows[0]).toMatchObject({
      kind: "look", subject: "sink_1", text: "싱크대 쪽을 가까이 봄 · 컵 보임",
      data: { trigger: "stalled", target: "sink_1", tool: "look_closer", reason: "싱크대 안을 보려고", result: { ok: true, frames: 3 }, plan_id: "plan:pam-1", step_id: "plan:pam-1:4" },
    });
    expect(rows[1]).toMatchObject({ subject: null, text: "기다림", data: { trigger: "unknown_fact", target: null, tool: "wait", result: null, plan_id: null, step_id: null } });
    const day = daySummary(db, rows[0]!.day);
    expect(day.observation_text + day.action_summary).not.toContain("가까이");
  });

  it("VLM 분석 없음은 이유 글로, 감지 오류는 yolo 줄로 적는다", () => {
    const { db, subs } = wired();
    subs.brain!({ type: "observe", at_ms: 1, frame_id: "e1", captured_at_ms: 1, yolo: null, vlm: null, vlm_missing: "timeout" });
    subs.brain!({ type: "observe", at_ms: 2, frame_id: "e2", captured_at_ms: 2, yolo: null, yolo_missing: "error", vlm: null });
    expect(db.list({}).map((r) => [r.kind, r.text, r.data])).toEqual([
      ["vlm", "시간 초과로 VLM 분석 없음", { captured_at_ms: 1, missing: "timeout" }],
      ["yolo", "감지 오류로 YOLO 분석 없음", { captured_at_ms: 2, yolo_missing: "error", vlm_missing: null }],
    ]);
  });

  it("World State 변화: 등장·사라짐(사람 포함)은 detection, 나머지는 world", () => {
    const { db, subs } = wired();
    for (const kind of ["appeared", "gone", "person_appeared", "person_gone", "state", "device", "vlm", "out_of_view"] as const) {
      subs.brain!({ type: "world_change", at_ms: 1, kind, text: kind });
    }
    expect(db.list({}).map((r) => r.kind)).toEqual(["detection", "detection", "detection", "detection", "world", "world", "world", "world"]);
    expect(db.list({})[4]!.data).toEqual({ kind: "state" });
  });

  it("판단 실패는 이유와 함께, 고른 행동은 그 이름으로 적는다", () => {
    const { db, subs } = wired();
    const base = { type: "decision" as const, at_ms: 1, seq: 1, text_sent: "t", memory_version: 1, world: { objects: [], person_visible: false, vlm_missing: 0, yolo_missing: 0 } };
    subs.brain!({ ...base, id: "pam-1", status: "failed", prediction: null, action: null, error: "PAM 연결 실패" });
    subs.brain!({ ...base, id: "pam-2", status: "valid", prediction: { observation: "o", reasoning: "r", task_index: 0 }, action: "컵 치우기" });
    expect(db.list({ kinds: ["decision"] }).map((r) => r.text)).toEqual(["판단 실패: PAM 연결 실패", "컵 치우기"]);
  });

  it("가전: 처음 알린 상태는 적지 않고, 그 뒤 바뀐 값만 이름과 함께 적는다", () => {
    const { db, subs } = wired();
    const s = (twin: Record<string, unknown>, at: string): DeviceState => ({ id: "ac_1", online: true, twin, matter: {}, updatedAt: at });
    subs.device!(s({ power: false, setpoint: 24 }, "2026-11-07T00:00:00.000Z"), { initial: true, label: "에어컨" });
    subs.device!(s({ power: true, setpoint: 24 }, "2026-11-07T00:00:01.000Z"), { label: "에어컨" });
    subs.device!(s({ power: true, setpoint: 24 }, "2026-11-07T00:00:02.000Z"), { label: "에어컨" });
    expect(db.list({ kinds: ["device"] }).map((r) => [r.text, r.data])).toEqual([["에어컨 power true", { attr: "power", from: false, to: true }]]);
  });

  it("계획은 목표와 상태 글로, 단계는 data에 적는다", () => {
    const { db, subs } = wired();
    subs.plan!({
      id: "cup-1", revision: 2, source: "planner", goal: "컵 치우기", judgment: "", dryRun: true, robot: { position: null, room: null }, path: [], legs: [],
      steps: [{ id: "s1", kind: "wait", label: "기다리기", status: "active" }], status: "running", updatedAt: "2026-11-07T00:00:00.000Z",
    });
    expect(db.list({ kinds: ["plan"] })[0]).toMatchObject({
      at_ms: Date.UTC(2026, 10, 7), subject: "cup-1", text: "컵 치우기 진행 중", data: { revision: 2, status: "running", steps: [{ id: "s1", label: "기다리기", status: "active" }] },
    });
  });

  it("떼면 더 적지 않는다", () => {
    const db = HistoryDb.open(":memory:");
    let offs = 0;
    const stop = attachRecorder(db, {
      onDevice: () => () => { offs++; }, onBrain: () => () => { offs++; }, onPlan: () => () => { offs++; }, onMode: () => () => { offs++; },
    });
    stop();
    expect(offs).toBe(4);
  });
});

describe("한 번만 쓰기(기록 노드)", () => {
  const key = (msg: string, boot = "b1") => ({ topic: "/world/changes", group: "recorder", key: "_", msg, boot });

  it("같은 메시지 열쇠는 한 번만 쓰고, 기록 줄과 처리표가 한 트랜잭션이다", () => {
    const db = HistoryDb.open(":memory:");
    expect(db.once(key("b1/h#1/world/i1/1"), () => db.add("world", 1000, "컵 보임"))).toBe(true);
    expect(db.once(key("b1/h#1/world/i1/1"), () => db.add("world", 1000, "컵 보임"))).toBe(false);
    expect(() => db.once(key("b1/h#1/world/i1/2"), () => { db.add("world", 2000, "반쯤 쓴 줄"); throw new Error("쓰다 실패"); })).toThrow("쓰다 실패");
    expect(db.list({}).map((r) => r.text)).toEqual(["컵 보임"]);
    expect(db.once(key("b1/h#1/world/i1/2"), () => db.add("world", 2000, "다시 쓴 줄"))).toBe(true);
    expect(db.list({}).map((r) => r.text)).toEqual(["컵 보임", "다시 쓴 줄"]);
  });

  it("다른 기동의 처리표 줄을 지운다", () => {
    const db = HistoryDb.open(":memory:");
    db.once(key("b0/h#1/world/i1/1", "b0"), () => {});
    db.once(key("b1/h#1/world/i1/1", "b1"), () => {});
    db.forgetOtherBoots("b1");
    expect(db.once(key("b0/h#1/world/i1/1", "b0"), () => {})).toBe(true);
    expect(db.once(key("b1/h#1/world/i1/1", "b1"), () => {})).toBe(false);
  });

  it("가전 지난 값을 기기마다 남기고 읽는다", () => {
    const db = HistoryDb.open(":memory:");
    expect(db.deviceLast("tv")).toBeNull();
    db.setDeviceLast("tv", { on: true });
    db.setDeviceLast("tv", { on: false });
    expect(db.deviceLast("tv")).toEqual({ on: false });
  });
});

describe("기억 종류 나누기", () => {
  it("후보 판본(fsm_candidates)은 실행 기억으로 뽑히지 않고 candidatesFor로만 읽는다", () => {
    const db = HistoryDb.open(":memory:");
    const robot = db.saveMemory({ kind: "fsm", memory: CUP_FSM_MEMORY, day: "2026-11-10", appliesDay: "2026-11-11", source: "reflection" });
    const cand = db.saveMemory({ kind: "fsm_candidates", memory: candidateFsmOf(CUP_FSM_MEMORY), day: "2026-11-10", appliesDay: "2026-11-11", source: "reflection" });
    expect(cand).toBeGreaterThan(robot);
    expect(db.memoryFor("2026-11-11")!.version).toBe(robot);
    expect(db.latestMemoryVersion()).toBe(robot);
    expect(db.memoryVersions().map((v) => v.kind)).toEqual(["fsm"]);
    expect(db.candidatesFor("2026-11-11")).toMatchObject({ version: cand, kind: "fsm_candidates" });
    expect(db.candidatesFor("2026-11-10")).toBeNull();
    expect(() => db.pinMemory("2026-11-11", cand)).toThrow(/not an execution memory/);
  });
});

describe("TV 시청 종료 기록", () => {
  it("/act/tv_habit을 「TV 시청 관측」 줄로 남기고, tvHabitEvents가 시스템 날 범위의 사건을 시각 차례로 돌려준다", () => {
    const db = HistoryDb.open(":memory:");
    try {
      const write = machineWrites(db)["/act/tv_habit"] as (body: TvHabitEvent) => void;
      const at = Date.parse("2026-11-20T11:00:00Z");
      write({ home: "h", device: "tv_1", kind: "watch_end", atMs: at + 60_000, originId: "b" });
      write({ home: "h", device: "tv_1", kind: "watch_end", atMs: at, originId: "a" });
      expect(db.list({ kinds: ["household"], limit: 10 }).map((r) => [r.text, r.subject])).toEqual([["TV 시청 관측", "tv_1"], ["TV 시청 관측", "tv_1"]]);
      const day = db.dayOf(at);
      expect(db.tvHabitEvents(day, day).map((e) => e.originId)).toEqual(["a", "b"]);
      expect(db.tvHabitEvents("2000-01-01", "2000-01-02")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("컵 사건 기록", () => {
  it("/act/cup_observation을 「컵 사용 관측」 줄로 남기고, cupEvents가 시스템 날 범위의 사건을 시각 차례로 돌려준다", () => {
    const db = HistoryDb.open(":memory:");
    try {
      const write = machineWrites(db)["/act/cup_observation"] as (body: CupEvent) => void;
      const base = { home: "h", cup: "cup_1", surface: "table_1" };
      const at = Date.parse("2026-11-20T03:00:00Z");
      write({ ...base, kind: "put_away", by: "resident", atMs: at + 60_000, originId: "b" });
      write({ ...base, kind: "cup_left", atMs: at, originId: "a" });
      expect(db.list({ kinds: ["household"], limit: 10 }).map((r) => [r.text, r.subject])).toEqual([["컵 사용 관측", "cup_1"], ["컵 사용 관측", "cup_1"]]);
      const day = db.dayOf(at);
      expect(db.cupEvents(day, day).map((e) => e.kind)).toEqual(["cup_left", "put_away"]);
      expect(db.cupEvents("2000-01-01", "2000-01-02")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

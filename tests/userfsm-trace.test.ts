import { expect, it } from "vitest";
import type { FsmTimerTrace, UserFsmJudgment } from "../src/contract/userfsm.js";
import { evidenceLine, evidenceText } from "../src/brain/userfsm/labels.js";
import { HomeTrace } from "../src/server/home/trace.js";

const T = (sec: number) => 1_796_000_000_000 + sec * 1000;
const judgment = (j: Partial<UserFsmJudgment> & Pick<UserFsmJudgment, "happened" | "state">): UserFsmJudgment =>
  ({ observed_ms: T(0), trigger: "none", rejected: [], ...j });

it("검증된 시청과 선택된 컵 정리를 별개로 기록한다", () => {
  const trace = new HomeTrace("e", () => T(100), () => {});
  const viewing = { device_id: "tv_1", person_id: "person", frame_id: "frame_1", power_on_ms: T(29), watching_ms: T(30) };
  const signal = { t: T(30), trigger: "watching tv from sofa", viewing };
  trace.userFsm(judgment({ observed_ms: T(30), happened: [
    { t: T(29), kind: "ignore", trigger: "tv on", from: "drinking ongoing" },
    { ...signal, kind: "timer_stop", activity: "drinking" },
    { ...signal, kind: "action", action: "clear cup" },
    { ...signal, kind: "move", from: "drinking ongoing", to: "watching_tv ongoing" },
  ], state: "watching_tv ongoing" }));
  const observations = trace.snapshot().rows;
  expect(observations.map((row) => [row.event, row.fsm, row.output])).toEqual([
    ["trigger", undefined, "TV 켜짐"],
    ["fsm_move", "check", "소파에서 TV 시청"],
    ["fsm_move", "timer_stop", "타이머 멈춤"],
    ["fsm_move", "move", "TV 시청 중"],
  ]);
  trace.userFsmSelection(signal, { decision_id: "userfsm-clean", object_id: "cup_1" }, "컵 치우기", T(31));
  expect(trace.snapshot().rows.at(-1)).toMatchObject({
    event: "fsm_move", fsm: "action", cause_id: observations[1]?.id, refs: { decision_id: "userfsm-clean", object_id: "cup_1" },
    input: "TV 켜짐 + 소파에서 TV 시청", output: "컵 치우기", started_ms: T(31), ended_ms: T(31),
  });
});

function rows(list: UserFsmJudgment[], timers: FsmTimerTrace[][] = []) {
  const trace = new HomeTrace("e", () => T(100), () => {});
  list.forEach((judgment, index) => trace.userFsm(judgment, timers[index]));
  return trace.snapshot().rows.map((r) => [r.kind, r.name, r.input, r.output]);
}

it("08: 자리 떠남 → 타이머 시작(5초) → 타이머 만료 → 음수 끝", () => {
  expect(rows([
    judgment({ observed_ms: T(30), trigger: "left seat(chair)", evidence: { subject: "person", relation: "sitting_on", object: "chair", change: "end" },
      happened: [{ t: T(30), kind: "timer_start", trigger: "left seat(chair)" }], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(32), happened: [], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(36), happened: [{ t: T(35), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
      { t: T(35), kind: "action", trigger: "Timeout", action: "clear cup" }], state: "drinking done" }),
  ], [[], [], [{ kind: "timer_end", before: 0, t: T(35), activity: "drinking", remainingMs: 0 }]])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 앉아 있다 의자1 끝", "자리 떠남(의자)"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 5초"],
    ["AGENT", "사용자 FSM 판단", "음수 중", "타이머 끝남"],
    ["AGENT", "사용자 FSM 판단", "타이머 끝남", "음수 끝"],
  ]);
});

it("마시기 시작(관계 근거)은 화살표 없이 LLM 상태로 맞춘 이동(align)도 사용자 FSM 판단 줄이고(입력은 바로 앞 Trigger), 가전 Trigger는 가전 신호, 멈춘 타이머는 타이머 멈춤", () => {
  expect(rows([
    judgment({ trigger: "drinking started", evidence: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" },
      happened: [{ t: T(0), kind: "ignore", trigger: "drinking started", from: "idle" },
        { t: T(0), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }], state: "drinking ongoing" }),
    judgment({ trigger: "sat down(chair)", happened: [{ t: T(1), kind: "timer_stop", trigger: "sat down(chair)" }], state: "drinking ongoing" }),
    judgment({ happened: [{ t: T(2), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing" }], state: "watching_tv ongoing" }),
    judgment({ happened: [{ t: T(3), kind: "skip", trigger: "tv off", action: "turn off tv" }], state: "watching_tv ongoing" }),
  ])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"],
    ["AGENT", "사용자 FSM 판단", "마시기 시작", "음수 중"],
    ["AGENT", "Trigger 인식", "판단 글", "앉음(의자)"],
    ["AGENT", "사용자 FSM 판단", "앉음(의자)", "타이머 멈춤"],
    ["AGENT", "Trigger 인식", "가전 신호", "TV 켜짐"],
    ["AGENT", "사용자 FSM 판단", "TV 켜짐", "TV 시청 중"],
    ["AGENT", "Trigger 인식", "가전 신호", "TV 꺼짐"],
  ]);
  // Trigger 줄이 없는 판단(LLM 상태 맞추기만)의 이동 줄 입력은 그때 상태다
  expect(rows([judgment({ happened: [{ t: T(4), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }], state: "drinking ongoing" })]))
    .toEqual([["AGENT", "사용자 FSM 판단", "대기", "음수 중"]]);
});

it("02: 자리 떠남(소파) 다음 새 사용자 상태는 TV 시청 끝이다", () => {
  expect(rows([judgment({ observed_ms: T(30), trigger: "left seat(sofa)", evidence: { subject: "person", relation: "sitting_on", object: "sofa", change: "end" },
    happened: [{ t: T(30), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" }], state: "watching_tv done" })])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(소파)", "TV 시청 끝"],
  ]);
});

it("상태가 그대로일 때 실행 요청으로 확인된 행동만 기록한다", () => {
  const trace = new HomeTrace("e", () => T(100), () => {});
  const cause = { t: T(40), trigger: "left seat(sofa)" };
  trace.userFsm(judgment({ observed_ms: T(40), trigger: cause.trigger,
    happened: [{ ...cause, kind: "action", from: "watching_tv ongoing", action: "turn off tv" }], state: "watching_tv ongoing" }));
  expect(trace.snapshot().rows.map(row => row.event)).toEqual(["trigger"]);
  trace.userFsmSelection(cause, { request_id: "tv:1" }, "TV 끄기", T(41));
  expect(trace.snapshot().rows.at(-1)).toMatchObject({ fsm: "action", input: "자리 떠남(소파)", output: "TV 끄기" });
});

// 02 2배 렌더: 근거 대상 낱말 sofa(자세 관계 sitting_on.sofa)가 영어로 나왔다. 장면 그래프 카드 표처럼 가구 이름표(couch → 소파)로 낸다
it("02: 소파에 앉음 근거는 Agent Trace 입력과 장면 그래프 카드 Trigger 줄에서 「사람1 앉아 있다 소파1 시작」이다(노드는 번호 붙은 이름, 하나뿐인 종류는 1)", () => {
  const evidence = { subject: "person", relation: "sitting_on", object: "sofa", change: "start" };
  expect(rows([judgment({ observed_ms: T(37), trigger: "sat down(sofa)", evidence,
    happened: [{ t: T(37), kind: "ignore", trigger: "sat down(sofa)", from: "watching_tv ongoing" }], state: "watching_tv ongoing" })]))
    .toEqual([["AGENT", "Trigger 인식", "사람1 앉아 있다 소파1 시작", "앉음(소파)"]]);
  expect(evidenceText(evidence)).toEqual({ kind: "relation", what: "사람1 앉아 있다 소파1", change: "시작" });
  expect(evidenceLine(evidenceText({ subject: "person", relation: "lying_on", object: "floor", change: "end" })!)).toBe("사람1 누워 있다 바닥1 끝");
  expect(evidenceLine(evidenceText({ subject: "person_2", relation: "sitting_on", object: "bed", change: "start" })!)).toBe("사람2 앉아 있다 침대1 시작");
});

it("Trigger가 없는 판단(없음)은 줄을 남기지 않는다", () => {
  expect(rows([judgment({ happened: [], state: "drinking ongoing" })])).toEqual([]);
});

it("여러 활동: 한 Trigger로 두 활동의 타이머가 켜지면 타이머 시작 줄마다 그 활동 타이머의 초(timer_ends)를 쓴다", () => {
  const fsmRows = rows([judgment({ observed_ms: T(30), trigger: "left seat(chair)", happened: [
    { t: T(30), kind: "timer_start", trigger: "left seat(chair)", activity: "drinking" },
    { t: T(30), kind: "timer_start", trigger: "left seat(chair)", activity: "watching_tv" },
  ], state: "watching_tv ongoing", timer_end_ms: T(40), timer_ends: { drinking: T(46), watching_tv: T(40) } })]).filter((r) => r[1] === "사용자 FSM 판단");
  expect(fsmRows).toEqual([
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 16초"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 10초"],
  ]);
});

it("여러 활동: 한 Trigger가 만든 상태와 접수된 행동이 각각 자기 출력을 낸다", () => {
  const trace = new HomeTrace("e", () => T(100), () => {});
  trace.userFsm(judgment({ observed_ms: T(30), trigger: "left seat(sofa)", happened: [
    { t: T(30), kind: "action", trigger: "left seat(sofa)", action: "clear cup", activity: "drinking" },
    { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    { t: T(30), kind: "action", trigger: "left seat(sofa)", action: "turn off tv", activity: "watching_tv" },
    { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done", activity: "watching_tv" },
  ], state: "watching_tv done" }));
  const cause = { t: T(30), trigger: "left seat(sofa)" };
  trace.userFsmSelection(cause, { decision_id: "clean" }, "컵 치우기", T(31));
  trace.userFsmSelection(cause, { request_id: "tv:1" }, "TV 끄기", T(31));
  expect(trace.snapshot().rows.filter(row => row.event === "fsm_move").map(row => [row.fsm, row.output])).toEqual([
    ["move", "음수 끝"],
    ["move", "TV 시청 끝"],
    ["action", "컵 치우기"],
    ["action", "TV 끄기"],
  ]);
});

it("02: LLM 상태 맞춤(align)으로 옮긴 판단 줄 입력은 맞추기 전 FSM이 마지막으로 받은 Trigger다(대기에서 무시된 앉음(소파) 뒤 LLM이 두 번 말한 TV 시청 중)", () => {
  const sat = judgment({ observed_ms: T(9), trigger: "sat down(sofa)", evidence: { subject: "person", relation: "sitting_on", object: "sofa", change: "start" },
    happened: [{ t: T(9), kind: "ignore", trigger: "sat down(sofa)", from: "idle" }], state: "idle" });
  const quiet = judgment({ observed_ms: T(17), happened: [], state: "idle" });
  const aligned = judgment({ observed_ms: T(18), happened: [{ t: T(18), kind: "align", trigger: "align", from: "idle", to: "watching_tv ongoing" }], state: "watching_tv ongoing" });
  expect(rows([sat, quiet, aligned])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 앉아 있다 소파1 시작", "앉음(소파)"],
    ["AGENT", "사용자 FSM 판단", "앉음(소파)", "TV 시청 중"],
  ]);
});

it("속성 근거는 「노드.속성 → 값」이다: 사람 사라짐 「사람1.장소 → 안 보임」, 사람 나타남 「사람1.장소 → 거실」", () => {
  expect(rows([
    judgment({ observed_ms: T(1), trigger: "person disappeared", evidence: { class: "person", attribute: "place", to: "not_visible" },
      happened: [{ t: T(1), kind: "ignore", trigger: "person disappeared", from: "idle" }], state: "idle" }),
    judgment({ observed_ms: T(3), trigger: "person appeared", evidence: { class: "person", attribute: "place", from: "not_visible", to: "living_room" },
      happened: [{ t: T(3), kind: "ignore", trigger: "person appeared", from: "idle" }], state: "idle" }),
  ])).toEqual([
    ["AGENT", "Trigger 인식", "사람1.장소 → 안 보임", "사람 사라짐"],
    ["AGENT", "Trigger 인식", "사람1.장소 → 거실", "사람 나타남"],
  ]);
  expect(evidenceLine(evidenceText({ class: "cup_2", attribute: "contents", from: "has_contents", to: "empty" })!)).toBe("컵2.내용물 → 비어 있음");
});

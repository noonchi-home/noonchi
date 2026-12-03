// Agent Trace의 사용자 FSM 줄(src/server/home/trace.ts HomeTrace.userFsm): 판단 한 번마다 FSM에 들어간 Trigger는 「Trigger 인식」(입력 근거 → 출력 Trigger 이름),
// 상태 이동·타이머·행동은 「사용자 FSM 판단」(PPT 06 슬라이드 말, 옛 이름 FSM 이동)(입력 바로 앞 Trigger 이름 → 출력 다음 상태·타이머·행동, 대시보드 오른쪽 열 시안) 줄이다(plans/2026-12-03-switch-to-userfsm.md W2-4 「Agent Trace 3줄: Trigger(근거), FSM 이동, 실행 단계」).
import { expect, it, vi } from "vitest";
import type { UserFsmJudgment } from "../src/contract/userfsm.js";
import { evidenceLine, evidenceText } from "../src/brain/userfsm/labels.js";
import { HomeTrace } from "../src/server/home/trace.js";

const T = (sec: number) => 1_796_000_000_000 + sec * 1000;
const judgment = (j: Partial<UserFsmJudgment> & Pick<UserFsmJudgment, "happened" | "state">): UserFsmJudgment =>
  ({ observed_ms: T(0), trigger: "none", rejected: [], ...j });

function rows(list: UserFsmJudgment[]) {
  const trace = new HomeTrace("e", () => T(100), () => {});
  for (const j of list) trace.userFsm(j);
  return trace.snapshot().rows.map((r) => [r.kind, r.name, r.input, r.output]);
}

it("08: 자리 떠남 → 타이머 시작(5초) → Timeout → 음수 끝(판단 줄 OUTPUT은 새 상태만, 행동은 빠진다)", () => {
  expect(rows([
    judgment({ observed_ms: T(30), trigger: "left seat(chair)", evidence: { subject: "person", relation: "sitting_on", object: "chair", change: "end" },
      happened: [{ t: T(30), kind: "timer_start", trigger: "left seat(chair)" }], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(32), happened: [], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(36), happened: [{ t: T(35), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
      { t: T(35), kind: "action", trigger: "Timeout", action: "clear cup" }], state: "drinking done" }),
  ])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 앉아 있다 의자1 끝", "자리 떠남(의자)"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 5초"],
    ["AGENT", "Trigger 인식", "타이머", "타이머 끝남"],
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

// 02 렌더: 사용자 FSM이 행동(TV 끄기)을 이동(TV 시청 끝)보다 먼저 냈다. 같은 Trigger의 행동과 이동은 차례와 상관없이 한 줄이다
it("02: 자리 떠남(소파) → 사용자 FSM 판단 한 줄 「TV 시청 끝」(행동이 이동보다 먼저 와도, OUTPUT은 새 상태만)", () => {
  expect(rows([judgment({ observed_ms: T(30), trigger: "left seat(sofa)", evidence: { subject: "person", relation: "sitting_on", object: "sofa", change: "end" },
    happened: [{ t: T(30), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" }], state: "watching_tv done" })])).toEqual([
    ["AGENT", "Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(소파)", "TV 시청 끝"],
  ]);
});

// 행동만 낸 판단(상태 그대로)의 줄 OUTPUT은 그 상태다: 행동 이름(TV 끄기)은 판단 줄에 쓰지 않는다(control 12-03)
it("행동만 낸 판단의 사용자 FSM 판단 줄 OUTPUT은 그대로인 상태다", () => {
  expect(rows([judgment({ observed_ms: T(40), trigger: "left seat(sofa)",
    happened: [{ t: T(40), kind: "action", trigger: "left seat(sofa)", from: "watching_tv ongoing", action: "turn off tv" }], state: "watching_tv ongoing" })]).slice(1))
    .toEqual([["AGENT", "사용자 FSM 판단", "자리 떠남(소파)", "TV 시청 중"]]);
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

it("여러 활동: 한 Trigger로 두 활동이 행동과 함께 옮기면 이동 줄마다 같은 활동의 행동만 짝짓는다(앞 활동 이동이 뒤 활동 행동을 가져가지 않는다)", () => {
  const trace = new HomeTrace("e", () => T(100), () => {});
  const event = vi.spyOn(trace, "event");
  trace.userFsm(judgment({ observed_ms: T(30), trigger: "left seat(sofa)", happened: [
    { t: T(30), kind: "action", trigger: "left seat(sofa)", action: "clear cup", activity: "drinking" },
    { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    { t: T(30), kind: "action", trigger: "left seat(sofa)", action: "turn off tv", activity: "watching_tv" },
    { t: T(30), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done", activity: "watching_tv" },
  ], state: "watching_tv done" }));
  expect(event.mock.calls.filter((c) => c[0] === "fsm_move").map((c) => [c[4]?.fsm, c[4]?.personState, c[4]?.action])).toEqual([
    ["move", "drinking done", "clear cup"],
    ["move", "watching_tv done", "turn off tv"],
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

it("속성 근거는 슬라이드 10 표기 「노드.속성 → 값」이다: 사람 사라짐 「사람1.장소 → 안 보임」, 사람 나타남 「사람1.장소 → 거실」(control 12-03)", () => {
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

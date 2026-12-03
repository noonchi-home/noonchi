// Agent Trace의 사용자 FSM 줄(src/server/home/trace.ts HomeTrace.userFsm): 판단 한 번마다 FSM에 들어간 Trigger는 「Trigger 인식」(입력 근거 → 출력 Trigger 이름),
// 상태 이동·타이머·행동은 「사용자 FSM 판단」(PPT 06 슬라이드 말, 옛 이름 FSM 이동)(입력 그때 상태 → 출력 다음 상태·타이머·행동) 줄이다(plans/2026-12-03-switch-to-userfsm.md W2-4 「Agent Trace 3줄: Trigger(근거), FSM 이동, 실행 단계」).
import { expect, it } from "vitest";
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

it("08: 자리 떠남 → 타이머 시작(5초) → Timeout → 음수 끝 · 컵 치우기", () => {
  expect(rows([
    judgment({ observed_ms: T(30), trigger: "left seat(chair)", evidence: { subject: "person", relation: "sitting_on", object: "chair", change: "end" },
      happened: [{ t: T(30), kind: "timer_start", trigger: "left seat(chair)" }], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(32), happened: [], state: "drinking ongoing", timer_end_ms: T(35) }),
    judgment({ observed_ms: T(36), happened: [{ t: T(35), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
      { t: T(35), kind: "action", trigger: "Timeout", action: "clear cup" }], state: "drinking done" }),
  ])).toEqual([
    ["AGENT", "Trigger 인식", "사람 앉아 있다 의자 끝", "자리 떠남(의자)"],
    ["AGENT", "사용자 FSM 판단", "음수 중", "타이머 시작 · 5초"],
    ["AGENT", "Trigger 인식", "타이머", "타이머 끝남"],
    ["AGENT", "사용자 FSM 판단", "음수 중", "음수 끝 · 컵 치우기"],
  ]);
});

it("마시기 시작(관계 근거)은 화살표 없이 LLM 상태로 맞춘 이동(align)도 사용자 FSM 판단 줄이고, 가전 Trigger는 가전 신호, 멈춘 타이머는 타이머 멈춤", () => {
  expect(rows([
    judgment({ trigger: "drinking started", evidence: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" },
      happened: [{ t: T(0), kind: "ignore", trigger: "drinking started", from: "idle" },
        { t: T(0), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }], state: "drinking ongoing" }),
    judgment({ trigger: "sat down(chair)", happened: [{ t: T(1), kind: "timer_stop", trigger: "sat down(chair)" }], state: "drinking ongoing" }),
    judgment({ happened: [{ t: T(2), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing" }], state: "watching_tv ongoing" }),
    judgment({ happened: [{ t: T(3), kind: "skip", trigger: "tv off", action: "turn off tv" }], state: "watching_tv ongoing" }),
  ])).toEqual([
    ["AGENT", "Trigger 인식", "사람 입에 대고 있다 컵1 시작", "마시기 시작"],
    ["AGENT", "사용자 FSM 판단", "대기", "음수 중"],
    ["AGENT", "Trigger 인식", "판단 글", "앉음(의자)"],
    ["AGENT", "사용자 FSM 판단", "음수 중", "타이머 멈춤"],
    ["AGENT", "Trigger 인식", "가전 신호", "TV 켜짐"],
    ["AGENT", "사용자 FSM 판단", "음수 중", "TV 시청 중"],
    ["AGENT", "Trigger 인식", "가전 신호", "TV 꺼짐"],
  ]);
});

// 02 2배 렌더: 근거 대상 낱말 sofa(자세 관계 sitting_on.sofa)가 영어로 나왔다. 장면 그래프 카드 표처럼 가구 이름표(couch → 소파)로 낸다
it("02: 소파에 앉음 근거는 Agent Trace 입력과 장면 그래프 카드 Trigger 줄에서 「사람 앉아 있다 소파 시작」이다", () => {
  const evidence = { subject: "person", relation: "sitting_on", object: "sofa", change: "start" };
  expect(rows([judgment({ observed_ms: T(37), trigger: "sat down(sofa)", evidence,
    happened: [{ t: T(37), kind: "ignore", trigger: "sat down(sofa)", from: "watching_tv ongoing" }], state: "watching_tv ongoing" })]))
    .toEqual([["AGENT", "Trigger 인식", "사람 앉아 있다 소파 시작", "앉음(소파)"]]);
  expect(evidenceText(evidence)).toEqual({ kind: "relation", what: "사람 앉아 있다 소파", change: "시작" });
  expect(evidenceLine(evidenceText({ subject: "person", relation: "lying_on", object: "floor", change: "end" })!)).toBe("사람 누워 있다 바닥 끝");
  expect(evidenceLine(evidenceText({ subject: "person", relation: "sitting_on", object: "bed", change: "start" })!)).toBe("사람 앉아 있다 침대 시작");
});

it("Trigger가 없는 판단(없음)은 줄을 남기지 않는다", () => {
  expect(rows([judgment({ happened: [], state: "drinking ongoing" })])).toEqual([]);
});

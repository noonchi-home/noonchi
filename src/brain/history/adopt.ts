// 반성 후보로 로봇 FSM 만들기. 모델을 부르지 않는다. 채택 검사는 없다(사용자 결정 2026-12-02): 코드 검사 → 배우지 않는 행동 빼기 → 뜻 검사 → 습관 거르기 →
// 로봇 FSM 모양 검사를 지난 후보는 그대로 판본에 들어간다.
// 로봇 FSM 만들기(adoptedFsm)는 석준 님 predictor_fsm을 사람 상태 FSM 화살표로 옮긴 것이다: 후보마다 화살표 하나(판단 답이 화살표 번호로 가리킨다).
// 후보 발생마다의 판정(src/brain/history/adopt-moments.ts, 반성 화면 「날마다 셈」)은 CheckDay와 검사 창 FOLLOW_SECONDS를 쓴다.
import type { Candidate, CandidateFsm } from "../../contract/fsm-memory.js";
import { ASK_ACTION, LEARNED_ACTIONS } from "../../act/tasks.js";
import { edgeLearned, validateMemory, type FsmEdge, type FsmMemory, type FsmState } from "../decision.js";

/** 후보 뒤 검사 창(초). */
export const FOLLOW_SECONDS = 300;

/** 하루치 발생 입력(자정부터 초). unseen에는 사람이 안 보인 구간과 로봇이 그 행동을 한 구간이 함께 든다. answered는 그 행동을 물은 질문에 답한 때. */
export interface CheckDay { start: number; end: number; candidate: number[]; action: number[]; unseen: [number, number][]; answered?: number[] }

/** 후보 열쇠: (출발 상태, 행동, 사건, 조건). 상태 id·후보 글은 반성이 바꾸지 않는다. */
export const adoptKey = (state: string, action: string, c: Candidate) => JSON.stringify([state, action, c.on, c.when ?? null]);
const trig = (on: string, when?: string | null) => JSON.stringify([on, when ?? null]);

/** 로봇 FSM: seed 상태는 seed 화살표 차례 그대로(사용자가 정한 습관은 늘), 배우는 행동 후보(습관 거르기가 뺀 skip 열쇠 말고)가 같은 트리거의 묻기(또는 행동 없는) 화살표를
 *  그 자리에서 바꾸고, 새 트리거면 끝에 더한다. 사용자가 정한 습관 자리와 트리거가 같은 후보·배우는 행동이 아닌 후보는 넣지 않는다. 후보 FSM은 바꾸지 않는다. */
export function adoptedFsm(c: CandidateFsm, seed: FsmMemory, skip: ReadonlySet<string> = new Set()): FsmMemory {
  const states: FsmState[] = c.states.map((s) => {
    const own = seed.states.find((x) => x.id === s.id);
    const next: FsmEdge[] = own ? own.next.map((e) => ({ ...e })) : [];
    for (const e of s.next) if (!next.some((x) => trig(x.on, x.when) === trig(e.on))) next.push({ to: e.to, on: e.on });
    for (const r of s.rules) {
      if (!LEARNED_ACTIONS.includes(r.action)) continue;
      for (const cand of r.candidates) {
        if (skip.has(adoptKey(s.id, r.action, cand))) continue;
        const edge: FsmEdge = { to: r.to, on: cand.on, ...(cand.when ? { when: cand.when } : {}), action: r.action };
        const at = next.findIndex((x) => trig(x.on, x.when) === trig(cand.on, cand.when));
        if (at === -1) next.push(edge);
        else if (!next[at]!.action || next[at]!.action === ASK_ACTION) next[at] = edge;
      }
    }
    // seed 상태의 하는 일 값은 seed 것(Codex b115d69 P2: 후보 값을 쓰면 정한 습관이 붙는 대상이 바뀐다). 설명만 후보 것
    return { id: s.id, description: s.description, activity: [...(own ?? s).activity], next };
  });
  // seed 상태는 후보 FSM에 늘 같은 id로 있다(validateCandidateFsm이 막는다)
  return validateMemory({ initial_state: c.initial_state, states }, "fsm") as FsmMemory;
}

/** 로봇 FSM → 후보 FSM 모양: 행동 없는 화살표는 next로, seed가 아닌 행동 화살표는 후보 하나짜리 rules로(같은 상태·도착·행동이면 한 규칙에 모은다).
 *  그날 후보 판본이 아직 없을 때 반성 요청의 후보 FSM이다. */
export function candidateFsmOf(m: FsmMemory): CandidateFsm {
  return {
    initial_state: m.initial_state,
    states: m.states.map((s) => {
      const rules: CandidateFsm["states"][number]["rules"] = [];
      for (const e of s.next) {
        if (!e.action || !edgeLearned(s.id, e)) continue;
        const cand: Candidate = { on: e.on, ...(e.when ? { when: e.when } : {}) };
        const same = rules.find((r) => r.to === e.to && r.action === e.action);
        if (same) same.candidates.push(cand);
        else rules.push({ to: e.to, action: e.action, candidates: [cand] });
      }
      return { id: s.id, description: s.description, activity: [...s.activity], next: s.next.filter((e) => !e.action).map(({ to, on }) => ({ to, on })), rules };
    }),
  };
}

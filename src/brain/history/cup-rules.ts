// 컵 습관(시나리오 1): 코드가 쓴 컵 사건(src/goal/cup.ts)을 채택 검사(adopt.ts checkCandidate, 바꾸지 않음)로 세어
// 「일어나면 바로 정리」(cup_leave_clear)와 「사용이 끝난 뒤 정리」(cup_after_next)를 고르고 고정 글 화살표로 쓴다. 모델 글이 없다.
import type { CupEvent } from "../../contract/cup.js";
import type { CheckMoment } from "../../contract/reflection.js";
import { ANY_STATE, ASK_ON_DRINKING, validateMemory, type FsmMemory } from "../decision.js";
import { checkCandidate, FOLLOW_SECONDS, type CheckDay, type CheckResult } from "../pam/adopt.js";
import { candidateMoments, type CandidateMoment } from "../pam/adopt-moments.js";

export const CUP_LEAVE_ON = "사용자가 컵을 식탁에 내려놓고 자리에서 일어난다.";
export const CUP_NEXT_ON = "사용자가 쓴 컵을 식탁에 둔 채 다른 활동을 시작한다.";
export type CupRule = "cup_leave_clear" | "cup_after_next";
const CLEAR = "컵 치우기";

/** 화살표 → 컵 규칙 id(고정 글로 쓴 화살표만). */
export function cupRuleOf(from: string | null, e: { to: string | null; on: string | null; action: string | null }): CupRule | null {
  if (from === "drinking" && e.on === CUP_LEAVE_ON) return e.action === CLEAR ? "cup_leave_clear" : e.to === "away" && !e.action ? "cup_after_next" : null;
  if (from === "away" && e.on === CUP_NEXT_ON && e.action === CLEAR) return "cup_after_next";
  return null;
}

/** 시각(ms) → 그 시간대의 자정부터 초. */
export const secOfDay = (atMs: number, offsetMinutes: number) =>
  Math.floor(((((atMs + offsetMinutes * 60_000) % 86_400_000) + 86_400_000) % 86_400_000) / 1000);

export interface CupDay { day: string; start: number; end: number; events: (CupEvent & { sec: number })[]; robot: [number, number][] }
type Outcome = NonNullable<CheckMoment["outcome"]>;
export interface CupCheck extends CheckResult { rule: CupRule; state: "drinking" | "away"; moments: (CandidateMoment & { day: string; outcome: Outcome | null })[] }

/** cup_left 하나에 그 뒤 첫 결과(300초 안, 다음 cup_left 전). assistance 뒤 missed가 오면 missed. */
function episodes(d: CupDay) {
  const left = d.events.filter((e) => e.kind === "cup_left").sort((a, b) => a.sec - b.sec);
  return left.map((l, i) => {
    const until = Math.min(l.sec + FOLLOW_SECONDS, left[i + 1]?.sec ?? Infinity);
    const after = d.events.filter((e) => e.kind !== "cup_left" && e.sec > l.sec && e.sec <= until).sort((a, b) => a.sec - b.sec);
    const missed = after.find((e) => e.kind === "missed");
    const first = after[0];
    const outcome: Outcome | null = missed ? "missed" : !first ? null : first.kind === "put_away" ? (first.by === "resident" ? "put_away" : "assistance") : (first.kind as Outcome);
    return { at: l.sec, outcome, actionAt: first?.kind === "put_away" && first.by === "resident" ? first.sec : null };
  });
}

function check(days: readonly CupDay[], rule: CupRule): CupCheck {
  const per = days.map((d) => {
    const all = episodes(d);
    const eps = all.filter((e) => rule === "cup_leave_clear" || (e.outcome !== "reused" && e.outcome !== "missed"));
    const blind = eps.filter((e) => e.outcome === null || e.outcome === "assistance").map((e) => [e.at, e.at + FOLLOW_SECONDS] as [number, number]);
    // ③(치운 뒤 돌아옴)의 로봇 구간은 못 봄으로 넣지 않는다: 따라오지 않음으로 센다(D2)
    const missedWindows = all.filter((e) => e.outcome === "missed").map((e) => [e.at, e.at + FOLLOW_SECONDS] as const);
    const robot = d.robot.filter(([s, t]) => !missedWindows.some(([a, b]) => s < b && t > a));
    const c: CheckDay = { start: d.start, end: d.end, candidate: eps.map((e) => e.at), action: eps.flatMap((e) => (e.actionAt === null ? [] : [e.actionAt])), unseen: [...blind, ...robot] };
    return { d, eps, c };
  });
  const r = checkCandidate(per.map((x) => x.c));
  const moments = per.flatMap(({ d, eps, c }) => candidateMoments(c).map((m) => ({ ...m, day: d.day, outcome: eps.find((e) => e.at === m.at)?.outcome ?? null })));
  return { ...r, rule, state: rule === "cup_leave_clear" ? "drinking" : "away", moments };
}

/** 두 검사와 고른 규칙. counter: 반례(돌아와 다시 마심 · 치운 뒤 돌아옴) 수. 바로 정리가 통과하면 그것, 아니면 반례가 있고 사용 뒤 정리가 통과하면 그것, 그 밖은 null(seed 묻기). */
export function cupChecks(days: readonly CupDay[]): { leave: CupCheck; after: CupCheck; counter: number; rule: CupRule | null } {
  const leave = check(days, "cup_leave_clear");
  const after = check(days, "cup_after_next");
  const counter = leave.moments.filter((m) => m.outcome === "reused" || m.outcome === "missed").length;
  return { leave, after, counter, rule: leave.passed ? "cup_leave_clear" : after.passed && counter >= 1 ? "cup_after_next" : null };
}

export function withCupRule(memory: FsmMemory, rule: CupRule | null): FsmMemory {
  if (!rule) return memory;
  const m = structuredClone(memory);
  const drinking = m.states.find((s) => s.id === "drinking");
  const away = m.states.find((s) => s.id === "away");
  if (!drinking || !away) return m;
  // 앞 기억(반성 거절 밤의 후보 = 그날 기억)에 있던 떠남 화살표는 버리고 묻기 화살표 자리에 새로 쓴다: 떠남 화살표는 늘 하나
  drinking.next = drinking.next.filter((e) => e.on !== CUP_LEAVE_ON);
  const at = drinking.next.findIndex((e) => e.on === ASK_ON_DRINKING);
  const edge = rule === "cup_leave_clear" ? { to: ANY_STATE, on: CUP_LEAVE_ON, action: CLEAR } : { to: "away", on: CUP_LEAVE_ON };
  if (at === -1) drinking.next.unshift(edge); else drinking.next[at] = edge;
  if (rule === "cup_after_next" && !away.next.some((e) => e.on === CUP_NEXT_ON)) away.next.push({ to: ANY_STATE, on: CUP_NEXT_ON, action: CLEAR });
  return validateMemory(m, "fsm") as FsmMemory;
}

// TV 습관(시나리오 2): 코드가 쓴 시청 종료(src/goal/tv-habit.ts)와 사용자가 리모컨으로 끈 기록(기록 줄 data.by, src/server/home/devices.ts)의
// 발생마다 판정(adopt-moments.ts). 시청 종료 뒤 사용자가 끈 발생이 하나라도 있으면(followed) TV 보는 중 → 자리에 없음 화살표(행동 없음)를 고정 글로 더한다.
// 채택 검사(비율·횟수)는 없다(사용자 결정 2026-12-02).
// 「TV 끄기」는 FSM 행동이 아니다(행동 목록 밖 행동은 validateMemory·checkInput이 거부한다): 검사 줄과 반성 화면에만 보이고, 명령은 늘 빈 자리 TV 규칙이 낸다.
import { validateMemory, type FsmMemory } from "../decision.js";
import type { CheckDay } from "../pam/adopt.js";
import { candidateMoments, type CandidateMoment } from "../pam/adopt-moments.js";

export const TV_END_ON = "사용자가 TV 보기를 끝내고 자리를 뜬다.";
/** 검사 줄과 반성 화면의 습관 이름(행동 목록에는 없다). */
export const TV_OFF_HABIT = "TV 끄기";
/** 눈치가 끈 때 그 앞 이만큼(초)은 못 봄: 그 시청 종료 뒤 사람이 끌 틈이 없었다. */
const ROBOT_SPAN_S = 5;

/** 그날 기록 창(초)과 시청 종료 시각, TV 꺼짐(누가 껐나). */
export interface TvDay { day: string; start: number; end: number; ends: number[]; offs: { sec: number; by: "resident" | "noonchi" }[] }
/** followed: 시청 종료 뒤 사용자가 끈 발생이 있는가. */
export interface TvCheck { rule: "tv_off_after_watch"; followed: boolean; moments: (CandidateMoment & { day: string })[] }

export function tvCheck(days: readonly TvDay[]): TvCheck {
  const per = days.map((d) => ({ d, c: {
    start: d.start, end: d.end, candidate: d.ends,
    action: d.offs.filter((o) => o.by === "resident").map((o) => o.sec),
    unseen: d.offs.filter((o) => o.by === "noonchi").map((o) => [o.sec - ROBOT_SPAN_S, o.sec] as [number, number]),
  } satisfies CheckDay }));
  const moments = per.flatMap(({ d, c }) => candidateMoments(c).map((m) => ({ ...m, day: d.day })));
  return { rule: "tv_off_after_watch", followed: moments.some((m) => m.verdict === "followed"), moments };
}

/** 습관이면 TV 보는 중 끝에 「시청을 끝내고 자리를 뜸 → 자리에 없음」(행동 없음) 하나. 이미 있으면 그대로. */
export function withTvRule(memory: FsmMemory, habit: boolean): FsmMemory {
  if (!habit) return memory;
  const m = structuredClone(memory);
  const tv = m.states.find((s) => s.id === "watching_tv");
  if (!tv || !m.states.some((s) => s.id === "away") || tv.next.some((e) => e.on === TV_END_ON)) return memory;
  tv.next.push({ to: "away", on: TV_END_ON });
  return validateMemory(m, "fsm") as FsmMemory;
}

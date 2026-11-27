// 하루 마치기·밤 반성 화면 글. 사용자 할 일과 지금 상태만 쓴다. 「PAM」을 쓰지 않는다(우리 부품 이름은 FSM 판단 · 밤 반성 · 채택 검사).
import { FSM_STATE_SHORT } from "../../../src/world/labels.ts";

/** 우연일 확률 글: 유효숫자 둘, 0.0001 아래는 「0.0001 미만」. */
export const pText = (p: number): string => (p < 0.0001 ? "0.0001 미만" : String(Number(p.toPrecision(2))));
const pct = (x: number) => Math.round(x * 100);

export const RW = {
  // 설정 창 날짜 줄
  closing: "밤 반성 중",
  skipped: (n: number) => (n === 1 ? "다음 날로 넘김" : `${n}일 넘김`),
  dayLine: (date: string, state: string | null) => (state ? `${date} · ${state}` : date),
  finish: "하루 마치기", cancel: "취소", ask: "하루를 마칠까요?", askLine: "오늘 기록으로 반성하고 다음 날로 넘겨요.", finishFailed: "하루를 마치지 못했어요",
  // 「FSM 바뀜」 칸
  pane: "FSM 바뀜",
  step: { start: "밤 반성 중", chunk: "하루 묶기", did: "사람이 한 일", candidate: "후보", count: "날마다 셈", adopt: "채택 검사", fsm: "FSM 바뀜", end: "밤 반성 끝", failed: "반성 실패", rejected: "반성 기억 안 씀" },
  /** 사람 상태 짧은 이름(사용자 확정 2026-11-27). 표에 없는 상태는 newState. */
  stateName: FSM_STATE_SHORT,
  newState: "새 상태",
  /** 시스템 날짜 YYYY-MM-DD → 「11월 29일」. */
  date: (day: string) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`,
  /** 판단 비교(설정 창 줄 · 창): 두 날 컵 떠남 뒤 첫 선택과 쓴 FSM 적용일, 그 사이 더한 관찰. */
  compare: { title: "판단 비교", show: "보기", none: "기록 없음", added: "더한 관찰", since: (md: string) => `${md}부터 쓴 FSM`,
    first: { clear: "컵 정리 시작", observe: "다음 활동 관찰", ask: "사용자에게 물어보기", none: "선택 없음" } },
  /** 자리에 없음에서 나가는 어느 상태로든 화살표가 가는 원(검토 Q1 기본). */
  otherActivity: "다른 활동",
  /** TV 습관(시청 종료 뒤 사용자가 리모컨으로 끔). habit: FSM 바뀜 칩(「TV 끄기」는 FSM 행동이 아니라 관찰한 습관이다). */
  tv: { watch: "TV 시청", end: "시청 종료", off: "TV 끄기", byRemote: "사용자가 리모컨으로 끔", habit: "TV 끄기 · 관찰한 습관" },
  /** 컵 습관(코드가 쓴 컵 사건 기록, 반성 사람이 한 일 · 같은 순간 · 다른 결과). */
  cup: { use: "식탁에서 컵을 사용함", putAway: "사용한 컵을 싱크대에 놓음", trigger: "컵을 내려놓고 자리에서 일어남",
    ended: "컵 사용을 끝내고 정리함", again: "돌아와 다시 마심", missed: "돌아왔는데 컵이 치워져 있음", same: "같은 순간 · 다른 결과" },
  maybe: (action: string) => `${action}?`,
  followCount: (k: number, n: number) => `뒤따름 ${k} / ${n}`,
  unseenCount: (n: number) => `못 봄 ${n}`,
  // 사용자가 정한 글 그대로(화면 글 검사 예외 표 scripts/lint-ui-copy.ts COPY_EXCEPTIONS에 있다)
  checkLine: (rate: number, rateMin: number, p: number, alpha: number, passed: boolean) =>
    `${pct(rate)}% (${pct(rateMin)}% 이상) · 우연일 확률 ${pText(p)} (${alpha} 미만) · ${passed ? "통과" : "통과 못 함"}`,
  chance: (p: number) => `우연일 확률 ${pText(p)}`,
  from: (md: string) => `${md}부터`,
  dropReason: { habit: "습관 거르기", chance: "우연", too_few: "횟수 적음", coach: "코치 행동", unchanged: "바뀐 것 없음", settings: "사용자가 정한 습관" },
  // 트윈 이름표
  tagChunk: (from: string, to: string, state: string) => `${from}~${to} · ${state}`,
  tagChunkTime: (from: string, to: string) => `${from}~${to}`,
  didPerson: "직접 함", didAnswer: "답으로 부탁",
  tagDid: (hm: string, action: string, how: string) => `${hm} · ${action} · ${how}`,
  tagCandidate: (action: string) => `후보 · ${action}`,
  tagFollowed: (md: string, gap: string) => `${md} · ${gap} 뒤 따라옴`,
  tagAnsweredNo: (md: string) => `${md} · 답 · 그대로 둬요`,
  tagUnseen: (md: string) => `${md} · 못 봄`,
  tagNotFollowed: (md: string) => `${md} · 따라오지 않음`,
  tagAdopted: (passed: boolean, action: string) => `${passed ? "채택" : "채택 안 함"} · ${action}`,
  tagFrom: (md: string, action: string) => `${md}부터 · ${action}`,
} as const;

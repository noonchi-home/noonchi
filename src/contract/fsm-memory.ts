// 사람 상태 FSM 기억의 타입: 판단 답(Prediction)·판단 기록 fsm(FsmStep)·후보 FSM(반성이 냄). 검사는 src/brain/decision.ts.
/** FSM 판단 답. fsm 기억이면 state(지금 사람 상태)·from(일어난 화살표가 나간 상태, 없으면 null)·next_index(그 상태 next 번호, 없으면 -1)가 늘 있고
 *  task_index는 서버가 그 화살표 행동으로 만든 값이다(답에는 task_index 칸이 없다). list 기억이면 task_index가 답이다. */
export interface Prediction { observation: string; reasoning: string; task_index: number; state?: string; from?: string | null; next_index?: number }

/** 판단 기록 fsm(사람 상태 FSM): 판단 답의 지금 사람 상태(state)와 일어난 화살표(출발 from·번호 next_index와 그 화살표의 to·on·when·action).
 *  화살표 없음이면 next_index -1이고 from·to·on·when·action이 null. learned: seed에 같은 출발·사건·행동 화살표가 없다(묻기 자리를 바꾼 배운 컵 치우기도 true). */
export interface FsmStep { state: string; from: string | null; next_index: number; to: string | null; on: string | null; when: string | null; action: string | null; learned: boolean }

/** 후보 하나: 사람 사건(on)과 사람 쪽 조건(when). 상태 id·이 글은 반성이 바꾸지 않는다(검사 결과가 (상태 id, 행동, on, when)에 묶인다). */
export interface Candidate { on: string; when?: string }
/** (출발 상태, 행동)마다 후보 1~3개와 도착(to: 상태 id 또는 "*"). */
export interface CandidateRule { to: string; action: string; candidates: Candidate[] }
/** 후보 FSM 상태: 행동 없는 화살표(next)와 배우는 행동의 후보 규칙(rules). */
export interface CandidateState { id: string; description: string; activity: string[]; next: { to: string; on: string }[]; rules: CandidateRule[] }
/** 후보 FSM(반성이 냄, 기록 DB 기억 종류 fsm_candidates). 로봇이 쓰는 FSM은 반성 뒤 검사를 지난 후보로 서버가 만든다(src/brain/history/adopt.ts adoptedFsm). */
export interface CandidateFsm { initial_state: string; states: CandidateState[] }

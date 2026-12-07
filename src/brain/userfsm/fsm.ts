// 사용자 FSM의 형식과 만드는 규칙. 밤에 LLM이 빈 FSM에서 시작해 이 형식으로 만든다.
// 규칙은 여기 한 곳에만 둔다: 규칙마다 LLM에게 줄 지시문 문장(prompt)과 LLM이 만든 FSM을 확인하는 코드(check)를 짝으로 둔다.
// 정오 쪽 FSM(src/brain/decision.ts)과는 따로다.

import { headWithin } from "../../shared/cut.js";
import { TV_VACANCY_EMPTY, TV_VACANCY_INTERRUPTED, TV_VACANCY_SECONDS, TV_VACANCY_TIMER } from "../../shared/userfsm.js";

export const START_TIMER = "Start_Timer";
export const STOP_TIMER = "Stop_Timer";
export const TIMEOUT = "Timeout";
// 상태 이름은 「활동 이름 + 띄어쓰기 + ongoing/done」(예: 「drinking ongoing」). 활동 목록의 영어 이름을 쓴다.
// (keyword 쪽 src/brain/keyword/lists.ts DOING·DONE). 띄어쓰기로 「undone」 같은 낱말과 가른다.
const DOING = " ongoing";
const DONE = " done";
/** 지시문 말: ko 한국어, en 영어(두 판을 같은 기록으로 견줘 나은 쪽을 남긴다). */
export type Lang = "ko" | "en";

/** 화살표 하나: 신호들(이 중 하나만 와도 탄다) [조건] / 행동(없으면 비움) → 갈 상태.
 *  when(조건): 이 Trigger들이 모두 지금 성립할 때만 탄다(가전은 그 가전의 마지막 신호, 자리는 그 가구의 마지막 앉음 · 떠남, run.ts). */
export interface Edge { on: string[]; when?: string[]; action?: string; to: string }
/** 상태 하나: 이름(「~ ongoing」·「~ done」), 「~ ongoing」이면 타이머 초, 나가는 화살표들. */
export interface State { id: string; timerSec?: number; timerEvidence?: typeof TV_VACANCY_TIMER; next: Edge[] }
export interface UserFsm { states: State[] }
/** LLM이 고를 수 있는 목록. 신호 목록은 keyword 쪽이 정한다. 행동 목록에 타이머 켜기·끄기는 넣지 않는다(규칙이 따로 더한다). */
export interface Lists { states: readonly string[]; signals: readonly string[]; actions: readonly string[] }

export interface Rule {
  /** LLM에게 줄 지시문 문장(말마다). */
  prompt: (lists: Lists, lang: Lang) => string;
  /** 어긴 곳마다 한 줄. 빈 배열이면 지켰다. */
  check: (fsm: UserFsm, lists: Lists) => string[];
}

export const isDoing = (id: string) => id.endsWith(DOING) && id.length > DOING.length;
export const isDone = (id: string) => id.endsWith(DONE) && id.length > DONE.length;
/** 활동 이름: 「~ ongoing」·「~ done」이면 앞부분, 그 밖(idle·undone)은 이름 그대로(여러 활동 명세). */
export const activityOf = (id: string) => isDoing(id) ? headWithin(id, id.length - DOING.length) : isDone(id) ? headWithin(id, id.length - DONE.length) : id;
export const WATCHING_DONE = "watching_tv done";
export const isTvVacancyState = (s: State): boolean =>
  s.id === WATCHING_DONE && s.timerEvidence === TV_VACANCY_TIMER && s.timerSec === TV_VACANCY_SECONDS;
const hasTimer = (s: State): boolean => s.timerSec !== undefined && (isDoing(s.id) || isTvVacancyState(s));
const edges = (fsm: UserFsm) => fsm.states.flatMap((s) => s.next.map((e, i) => ({ s, e, where: `${s.id}[${i}]` })));
/** 말마다 다른 문장. */
const say = (lang: Lang, ko: string, en: string) => (lang === "en" ? en : ko);

export const RULES: readonly Rule[] = [
  {
    prompt: (l, lang) => say(lang, `상태는 이 목록에서만 고르고, 한 상태는 한 번만 쓴다: ${l.states.join(", ")}`,
      `Pick states only from this list and use each state once: ${l.states.join(", ")}`),
    check: (fsm, l) => fsm.states.flatMap((s, i) => [
      ...(l.states.includes(s.id) ? [] : [`상태 ${s.id}: 상태 목록에 없다`]),
      ...(fsm.states.findIndex((t) => t.id === s.id) === i ? [] : [`상태 ${s.id}: 두 번 나온다`]),
    ]),
  },
  {
    prompt: (_, lang) => say(lang,
      `모든 상태 이름은 『활동 이름${DOING}』이나 『활동 이름${DONE}』으로 쓴다(예: drinking${DOING}, drinking${DONE}). 활동마다 「~${DOING}」과 「~${DONE}」을 짝으로 둔다. 「~${DOING}」이 있으면 같은 활동의 「~${DONE}」도 만든다.`,
      `Every state name is "<activity>${DOING}" or "<activity>${DONE}" (e.g. drinking${DOING}, drinking${DONE}). Keep the two states of an activity as a pair: if "<activity>${DOING}" exists, also make "<activity>${DONE}".`),
    check: (fsm) => [
      ...fsm.states.filter((s) => !isDoing(s.id) && !isDone(s.id)).map((s) => `상태 ${s.id}: 이름이 「활동 이름${DOING}」이나 「활동 이름${DONE}」 모양이 아니다`),
      ...fsm.states.filter((s) => isDoing(s.id))
        .filter((s) => !fsm.states.some((t) => t.id === activityOf(s.id) + DONE))
        .map((s) => `상태 ${s.id}: 짝인 ${activityOf(s.id) + DONE}이 없다`),
    ],
  },
  {
    prompt: (l, lang) => say(lang, `화살표의 신호는 이 목록과 ${TIMEOUT}(타이머 시간 다 됨)에서만 고른다. 여러 개를 고르면 그중 하나만 와도 탄다: ${l.signals.join(", ")}`,
      `Pick an arrow's triggers only from this list and ${TIMEOUT} (the timer ran out). With several, any one of them fires the arrow: ${l.signals.join(", ")}`),
    check: (fsm, l) => edges(fsm).flatMap(({ s, e, where }) => [
      ...(e.on.length ? [] : [`화살표 ${where}: 신호가 없다`]),
      ...e.on.filter((x) => x !== TIMEOUT && !l.signals.includes(x) && !(isTvVacancyState(s) && (x === TV_VACANCY_EMPTY || x === TV_VACANCY_INTERRUPTED))).map((x) => `화살표 ${where}: 신호 ${x}가 신호 목록에 없다`),
    ]),
  },
  {
    prompt: (l, lang) => say(lang, `화살표의 행동은 이 목록과 ${START_TIMER}(타이머 켜기)·${STOP_TIMER}(타이머 끄기)에서 하나만 고르거나, 할 일이 없으면 비운다: ${l.actions.join(", ")}`,
      `Pick at most one action per arrow from this list or ${START_TIMER} (start the timer) / ${STOP_TIMER} (stop the timer); leave it out when there is nothing to do: ${l.actions.join(", ")}`),
    check: (fsm, l) => edges(fsm)
      .filter(({ e }) => e.action !== undefined && e.action !== START_TIMER && e.action !== STOP_TIMER && !l.actions.includes(e.action))
      .map(({ e, where }) => `화살표 ${where}: 행동 ${e.action}이 행동 목록에 없다`),
  },
  {
    prompt: (_, lang) => say(lang, "한 상태에서 같은 신호로 탈 수 있는 화살표는 하나뿐이다.", "In one state, at most one arrow may fire on the same trigger."),
    check: (fsm) => fsm.states.flatMap((s) => {
      const all = s.next.flatMap((e) => e.on);
      return [...new Set(all.filter((x, i) => all.indexOf(x) !== i))].map((x) => `상태 ${s.id}: 신호 ${x}로 탈 화살표가 둘 이상이다`);
    }),
  },
  {
    prompt: (_, lang) => say(lang, `타이머 초(timerSec)는 「~${DOING}」 상태에만 두고, 0보다 큰 수로 쓴다.`, `Put timerSec only on "<activity>${DOING}" states, as a number above 0.`),
    check: (fsm) => fsm.states.filter((s) => s.timerSec !== undefined).flatMap((s) => [
      ...((hasTimer(s) && (s.timerEvidence === undefined || isTvVacancyState(s))) ? [] : [`상태 ${s.id}: 「~${DOING}」이 아닌데 타이머 초가 있다`]),
      ...(Number.isFinite(s.timerSec) && s.timerSec! > 0 ? [] : [`상태 ${s.id}: 타이머 초 ${s.timerSec}는 0보다 큰 수가 아니다`]),
    ]),
  },
  {
    prompt: (_, lang) => say(lang, `${START_TIMER}·${STOP_TIMER}는 타이머 초가 있는 「~${DOING}」 상태의 제자리 화살표(같은 상태로 돌아오는 화살표)에만 쓴다.`,
      `Use ${START_TIMER} / ${STOP_TIMER} only on self-loop arrows (arrows back to the same state) of an "<activity>${DOING}" state that has timerSec.`),
    check: (fsm) => edges(fsm)
      .filter(({ e }) => e.action === START_TIMER || e.action === STOP_TIMER)
      .filter(({ s, e }) => !(hasTimer(s) && e.to === s.id))
      .map(({ e, where }) => `화살표 ${where}: ${e.action}는 타이머 있는 「~${DOING}」의 제자리 화살표에만 쓴다`),
  },
  {
    prompt: (_, lang) => say(lang, `${TIMEOUT} 신호는 타이머 초가 있는 「~${DOING}」 상태에서만 나간다.`, `${TIMEOUT} leaves only from an "<activity>${DOING}" state that has timerSec.`),
    check: (fsm) => edges(fsm)
      .filter(({ s, e }) => e.on.includes(TIMEOUT) && !hasTimer(s))
      .map(({ where }) => `화살표 ${where}: ${TIMEOUT}는 타이머 있는 「~${DOING}」에서만 나간다`),
  },
  {
    prompt: (_, lang) => say(lang, "화살표가 가는 상태는 이 FSM 안에 있는 상태여야 한다.", "An arrow must go to a state inside this FSM."),
    check: (fsm) => edges(fsm)
      .filter(({ e }) => !fsm.states.some((t) => t.id === e.to))
      .map(({ e, where }) => `화살표 ${where}: 가는 상태 ${e.to}가 FSM에 없다`),
  },
  {
    prompt: (_, lang) => say(lang,
      `「<활동>${DONE}」으로 가는 화살표는 같은 활동의 상태에서만 나간다(예: watching_tv${DOING} → watching_tv${DONE}은 되고, drinking${DOING} → watching_tv${DONE}은 안 된다). 다른 활동의 「<활동>${DOING}」으로 가는 화살표는 어느 상태에서 나가도 된다.`,
      `An arrow to "<activity>${DONE}" leaves only from a state of the same activity (watching_tv${DOING} → watching_tv${DONE} is fine; drinking${DOING} → watching_tv${DONE} is not). An arrow to another activity's "<activity>${DOING}" may leave from any state.`),
    check: (fsm) => edges(fsm)
      .filter(({ s, e }) => isDone(e.to) && activityOf(e.to) !== activityOf(s.id))
      .map(({ e, where }) => `화살표 ${where}: 「${e.to}」로 가는 화살표는 같은 활동의 상태에서만 나간다`),
  },
];

/** LLM 지시문에 넣을 규칙 글(번호 붙임). */
export const rulesPrompt = (lists: Lists, lang: Lang = "ko"): string => RULES.map((r, i) => `${i + 1}. ${r.prompt(lists, lang)}`).join("\n");

/** LLM이 만든 FSM이 규칙을 어긴 곳. 빈 배열이면 통과. */
export const checkFsm = (fsm: UserFsm, lists: Lists): string[] => RULES.flatMap((r) => r.check(fsm, lists));

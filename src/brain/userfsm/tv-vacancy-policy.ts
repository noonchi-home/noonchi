import { TV_VACANCY_EMPTY, TV_VACANCY_INTERRUPTED, TV_VACANCY_SECONDS, TV_VACANCY_TIMER } from "../../shared/userfsm.js";
import { START_TIMER, STOP_TIMER, TIMEOUT, WATCHING_DONE, isTvVacancyState, type Edge, type State, type UserFsm } from "./fsm.js";
import { WATCHING_TV } from "./labels.js";

export const SOFA_DEPARTURE = "left seat(sofa)";
export const TV_OFF_ACTION = "turn off tv";

const TV_VACANCY_EDGES: readonly Edge[] = [
  { on: [TV_VACANCY_EMPTY], action: START_TIMER, to: WATCHING_DONE },
  { on: [TV_VACANCY_INTERRUPTED], action: STOP_TIMER, to: WATCHING_DONE },
  { on: [TIMEOUT], action: TV_OFF_ACTION, to: WATCHING_DONE },
];
const vacancyTriggers = new Set(TV_VACANCY_EDGES.flatMap(edge => edge.on));

export function tvVacancyState(fsm: UserFsm) {
  return fsm.states.find(isTvVacancyState);
}

export function withTvVacancyTimer(fsm: UserFsm): UserFsm {
  const watching = fsm.states.find(s => s.id === WATCHING_TV);
  const done = fsm.states.find(s => s.id === WATCHING_DONE);
  if (!watching || !done) return fsm;
  const departure = watching.next.find(edge => edge.to === WATCHING_DONE &&
    edge.action === TV_OFF_ACTION && edge.on.includes(SOFA_DEPARTURE));
  if (!departure) return fsm;
  const { action: _, ...transition } = departure;
  const states = fsm.states.map<State>(state => {
    if (state === watching) {
      const next = state.next.flatMap(edge => {
        if (edge !== departure) return [edge];
        const on = edge.on.filter(trigger => trigger !== SOFA_DEPARTURE);
        return [...(on.length ? [{ ...edge, on }] : []), { ...transition, on: [SOFA_DEPARTURE] }];
      });
      return { ...state, next };
    }
    if (state === done && !tvVacancyState(fsm)) {
      const next = state.next.flatMap(edge => {
        const on = edge.on.filter(trigger => !vacancyTriggers.has(trigger));
        return on.length ? [{ ...edge, on }] : [];
      });
      return { ...state, timerSec: TV_VACANCY_SECONDS, timerEvidence: TV_VACANCY_TIMER,
        next: [...next, ...TV_VACANCY_EDGES.map(edge => ({ ...edge, on: [...edge.on] }))] };
    }
    return state;
  });
  return { states };
}

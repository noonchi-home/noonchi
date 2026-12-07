import type { ManualComparison, ManualEntry, ManualFsm, ManualObservation, ManualPolicy, ManualScores, ManualSignal, ManualVersions } from "../../contract/manual-learning.js";
import { advance, idle, recordingRef, sourceKey, validateManualFsm } from "./runtime.js";
import type { FsmLlm } from "../llm/index.js";
import { START_TIMER, STOP_TIMER, TIMEOUT, type Lang, type Lists, type UserFsm } from "../userfsm/fsm.js";
import { buildFsm } from "../userfsm/night.js";
import { DRINKING, SOFA_WATCH, WATCHING_TV, WATCH_EDGE, isWatchCleanup, watchingSignal } from "../userfsm/sofa-viewing.js";
export { WATCH_EDGE } from "../userfsm/sofa-viewing.js";
import type { CameraResult } from "../userfsm/run.js";
import { SOFA_DEPARTURE, tvVacancyState, withTvVacancyTimer } from "../userfsm/tv-vacancy-policy.js";
import type { UserFsmVersion, UserFsmVersions } from "./store.js";

type Episode = { target: string; kind: "tv" | "cup"; rows: ManualObservation[] };
function captureTimeline(records: ManualEntry[]) {
  const events: ManualObservation[] = [];
  const execution = new Map<ManualObservation, boolean | string>();
  const series = new Map<ManualObservation, string>();
  let batch: ManualObservation[] = [];
  let previousSource: string | undefined;
  let segment = 0;
  const flush = () => {
    events.push(...batch.sort((a,b) => a.evidence.offsetMs - b.evidence.offsetMs));
    batch = [];
  };
  for (const entry of records) {
    const o = entry.observation;
    if (!o) { flush(); continue; }
    const origin = entry.videoRun ?? !!entry.live;
    const recording = recordingRef(o);
    const source = JSON.stringify([o.scene,recording,origin,recording ? o.evidence.medium : null]);
    if (source !== previousSource) { flush(); segment++; previousSource = source; }
    execution.set(o,origin);
    series.set(o,recording ? String(segment) : source);
    if (recording && o.actor !== "agent" && o.actor !== "device" && o.signal !== "timeout") batch.push(o);
    else {
      flush();
      if (o.evidence.medium !== "simulated") events.push(o);
    }
  }
  flush();
  return {events,execution,series};
}

function episodes({events, series}: ReturnType<typeof captureTimeline>): Episode[] {
  const episodes: Episode[] = [];
  const current = new Map<string, Episode>();
  for (const o of events) {
    if (o.evidence.medium === "simulated") continue;
    const start = o.signal === "drinking" ? "cup" : o.signal === "watching" ? "tv" : null;
    const key = JSON.stringify([series.get(o), o.target]);
    let episode = current.get(key);
    if (start && o.actor === "resident" && (!episode || episode.rows.some(x => ["cup_in_sink", "cup_reused", "tv_off"].includes(x.signal)))) {
      episode = { target: o.target, kind: start, rows: [] };
      episodes.push(episode);
      current.set(key, episode);
    }
    if (episode) episode.rows.push(o);
  }
  return episodes;
}
function after(rows: ManualObservation[], ...steps: ((o: ManualObservation) => boolean)[]): boolean {
  let i = 0;
  for (const o of rows) if (steps[i]!(o) && ++i === steps.length) return true;
  return false;
}
const is = (signal: ManualSignal, actor?: ManualObservation["actor"]) =>
  (o: ManualObservation) => o.signal === signal && (!actor || o.actor === actor);
const personalTv = (e: Episode) => after(e.rows, is("watching", "resident"), is("tv_off", "resident"));
const offAfterDeparture = (e: Episode) => after(e.rows, is("watching", "resident"), is("viewer_left", "resident"), is("tv_off", "resident"));
const personalCup = (e: Episode) => after(e.rows, is("drinking", "resident"), is("cup_left", "resident"), is("cup_in_sink", "resident"));
const carriedCup = (e: Episode) => after(e.rows, is("drinking", "resident"),
  o => o.actor === "resident" && (o.signal === "cup_carried_by_resident" || o.signal === "cup_carried"), is("cup_in_sink", "resident"));
// After someone else put the cup away, the resident looked for it or took the same cup back.
const premature = (e: Episode) => after(e.rows, is("cup_left", "resident"), is("cup_in_sink", "performer"),
  o => o.actor === "resident" && (o.signal === "cup_missing_on_return" || o.signal === "cup_carried_by_resident" || o.signal === "cup_reused"));
function returnInterval(e: Episode): number | null {
  let left: ManualObservation | undefined;
  for (const row of e.rows) {
    if (is("cup_left", "resident")(row)) left ??= row;
    if (row.signal === "cup_carried" || row.signal === "cup_carried_by_resident" || row.signal === "cup_in_sink") left = undefined;
    if (left && is("cup_reused", "resident")(row)) {
      const elapsed = row.evidence.ref === left.evidence.ref ? row.evidence.offsetMs - left.evidence.offsetMs : row.atMs - left.atMs;
      if (elapsed > 0) return elapsed;
    }
  }
  return null;
}
function observedWait(cases: Episode[], start: ManualSignal, finish: ManualSignal): number | null {
  const waits = cases.flatMap(e => {
    const index = e.rows.findIndex(is(start, "resident"));
    const left = e.rows[index];
    const back = left && e.rows.slice(index + 1).find(is(finish));
    if (!left || !back) return [];
    const elapsed = left.evidence.ref === back.evidence.ref ? back.evidence.offsetMs - left.evidence.offsetMs : back.atMs - left.atMs;
    return elapsed > 0 ? [elapsed] : [];
  }).sort((a, b) => a - b);
  return waits[Math.floor(waits.length / 2)] ?? null;
}

function score({events,execution,series}: ReturnType<typeof captureTimeline>, cases: Episode[], fsm: ManualFsm, policy: ManualPolicy) {
  const scores: ManualScores = { earlyCleanup: 0, missedHelp: 0, unnecessaryMoves: 0, unnecessaryQuestions: 0, duplicates: 0 };
  let unrecognizedPersonalCleanup = 0;
  const missedResidentOutcomes: string[] = [];
  const servedEvidence: string[] = [];
  const scenes = new Map<string, ManualObservation[]>();
  for (const o of events) {
    const key = series.get(o)!;
    const list = scenes.get(key) ?? [];
    list.push(o);
    scenes.set(key, list);
  }
  for (const e of cases) {
    const first = e.rows[0]!;
    const all = scenes.get(series.get(first)!) ?? [];
    const start = all.indexOf(first);
    const end = all.indexOf(e.rows.at(-1)!);
    let state = idle();
    const ids = new Set<string>();
    let cleanup = false;
    let visits = 0;
    let questions = 0;
    const reused = returnInterval(e) !== null;
    const switchedOff = personalTv(e);
    let observedDeparture = false;
    for (let i = 0; i <= end; i++) {
      const o = all[i]!;
      state = advance(state, fsm, policy, o, execution.get(o));
      const d = state.decision;
      if (i >= start && o.target === e.target) {
        if (switchedOff && is("tv_off", "resident")(o) && state.current !== "watch_ended")
          missedResidentOutcomes.push(sourceKey(o));
        if (reused && is("cup_left", "resident")(o)) observedDeparture = state.current === "drinking" && d?.action === "observe_next";
        if (reused && is("cup_reused", "resident")(o) && !(observedDeparture && state.current === "drinking"))
          missedResidentOutcomes.push(sourceKey(o));
      }
      if (!d || d.target !== e.target || i < start || d.action === "wait" || d.action === "observe_next") continue;
      if (ids.has(d.id)) continue;
      ids.add(d.id);
      if (d.action === "turn_off" || d.action === "carry_cup") {
        if (cleanup) scores.duplicates++;
        cleanup = true;
      }
      if (d.action === "inspect_cup") visits++;
      if (d.action === "ask_resident") questions++;
    }
    if (carriedCup(e) && state.current !== "drink_ended") unrecognizedPersonalCleanup++;
    const counterexample = premature(e) || reused;
    if (counterexample) {
      if (cleanup) scores.earlyCleanup++;
      scores.unnecessaryMoves += visits;
      scores.unnecessaryQuestions += questions;
    } else if (offAfterDeparture(e) || personalCup(e) || after(e.rows, is("cup_left", "resident"), is("cup_in_sink", "performer"))) {
      if (cleanup) servedEvidence.push(sourceKey(first));
      else scores.missedHelp++;
    }
  }
  return { scores, unrecognizedPersonalCleanup, missedResidentOutcomes, servedEvidence };
}
const keys = ["earlyCleanup", "missedHelp", "unnecessaryMoves", "unnecessaryQuestions", "duplicates"] as const;
type Comparison = ManualComparison & ReturnType<typeof score>;
const dominates = (a: Comparison, b: Comparison) => a.unrecognizedPersonalCleanup <= b.unrecognizedPersonalCleanup
  && a.missedResidentOutcomes.every(id => b.missedResidentOutcomes.includes(id))
  && b.servedEvidence.every(id => a.servedEvidence.includes(id))
  && keys.every(k => a.scores[k] <= b.scores[k]) && (a.unrecognizedPersonalCleanup < b.unrecognizedPersonalCleanup
    || a.missedResidentOutcomes.length < b.missedResidentOutcomes.length || keys.some(k => a.scores[k] < b.scores[k]));
const contradicted = (c: Comparison) => c.scores.earlyCleanup + c.missedResidentOutcomes.length;
// What the resident did next outranks help nobody was seen needing: fewer cleanups the resident undid and fewer
// unexpected returns win over missed help, as long as no personal cleanup, duplicate, visit or question is added.
const residentFirst = (a: Comparison, b: Comparison) => contradicted(a) < contradicted(b)
  && a.unrecognizedPersonalCleanup <= b.unrecognizedPersonalCleanup
  && (["unnecessaryMoves", "unnecessaryQuestions", "duplicates"] as const).every(k => a.scores[k] <= b.scores[k]);
const better = (a: Comparison, b: Comparison) => dominates(a, b) || residentFirst(a, b);

export function propose(records: ManualEntry[], before: ManualVersions, fsm: ManualFsm, policy: ManualPolicy) {
  const timeline = captureTimeline(records);
  const {events} = timeline;
  const cases = episodes(timeline);
  const next = structuredClone(fsm);
  const candidate = structuredClone(policy);
  const reasons: string[] = [];
  const directTv = cases.filter(personalTv);
  const departed = directTv.filter(offAfterDeparture);
  if (!next.states.includes("watching") && directTv.length) {
    next.states.push("watching", "watch_ended");
    const delay = observedWait(departed, "viewer_left", "viewing_area_empty") ?? observedWait(departed, "viewer_left", "tv_off");
    next.edges.push(delay ? { from: "watching", to: "watching", signals: ["viewer_left"], action: "start_timer", delayMs: delay }
      : { from: "watching", to: "watching", signals: ["viewer_left"], action: "observe" },
      { from: "watching", to: "watching", signals: ["watching"], action: "stop_timer" },
      { from: "watching", to: "watch_ended", signals: ["viewing_area_empty"], action: "consider_tv_off" });
  }
  if (directTv.length && !next.edges.some(e => e.from === "watching" && e.signals.includes("tv_off"))) {
    next.edges.push({ from: "watching", to: "watch_ended", signals: ["tv_off"], action: "observe" });
    reasons.push("사용자가 시청하던 TV를 직접 꺼 시청을 마친 기록");
  }
  if (cases.some(personalCup) || cases.some(carriedCup)) {
    if (!next.states.includes("drinking")) {
      next.states.push("drinking", "drink_ended");
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["drink_finished"], action: "consider_cup_cleanup" });
    }
    if (cases.some(carriedCup) && !next.edges.some(e => e.signals.includes("cup_in_sink")))
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["cup_in_sink"], action: "observe" });
    if (!next.edges.some(e => e.signals.includes("cup_left")))
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["cup_left"], action: "consider_cup_cleanup" });
    reasons.push("사용한 컵을 직접 싱크대로 옮긴 기록");
  }
  const intervals = cases.map(returnInterval).filter((n): n is number => n !== null).sort((a, b) => a - b);
  const delayMs = intervals[Math.floor(intervals.length / 2)];
  const leaving = next.edges.find(e => e.from === "drinking" && e.signals.includes("cup_left"));
  if (leaving && delayMs) {
    Object.assign(leaving, { to: "drinking", action: "start_timer", delayMs });
    if (!next.edges.some(e => e.from === "drinking" && e.signals.includes("cup_reused"))) {
      next.edges.push({ from: "drinking", to: "drinking", signals: ["cup_reused"], action: "stop_timer" },
        { from: "drinking", to: "drinking", signals: ["timeout"], action: "observe" });
    }
    if (next.states.includes("watching") && !next.edges.some(e => e.from === "drinking" && e.signals.includes("watching")))
      next.edges.push({ from: "drinking", to: "watching", signals: ["watching"], action: "consider_cup_cleanup" });
    candidate.priority = ["observe_next", "inspect_cup"];
    reasons.push("사용자가 식탁에 두고 떠난 컵을 돌아와 다시 사용한 기록");
  }
  validateManualFsm(next);
  const combinations: Comparison[] = [];
  for (const f of ["before", "candidate"] as const) for (const p of ["before", "candidate"] as const)
    combinations.push({ fsm: f, policy: p, ...score(timeline, cases, f === "before" ? fsm : next, p === "before" ? policy : candidate) });
  const original = combinations[0]!;
  // Prefer one change while its extra sibling does not improve any measured decision.
  let best = original;
  for (const c of [combinations[2]!, combinations[1]!, combinations[3]!]) if (better(c, best)) best = c;
  const fs = best.fsm === "candidate" ? next : fsm;
  const pol = best.policy === "candidate" ? candidate : policy;
  const evidence = [...new Set(cases.filter(e => personalTv(e) || personalCup(e) || carriedCup(e) || premature(e) || returnInterval(e) !== null).flatMap(e => e.rows.map(sourceKey)))];
  const reason = best === original ? ["관찰 근거 또는 기존 판본 대비 개선이 부족함"] : reasons;
  if (!directTv.length && cases.some(e => e.rows.some(is("tv_off", "unknown"))))
    reason.push("소등한 주체가 확인되지 않음");
  if (cases.some(carriedCup) && !cases.some(personalCup))
    reason.push("사용자가 컵을 들고 정리함 · 식탁에 남기고 떠난 뒤 도움을 받은 근거는 별도 확인");
  return { fsm: fs, policy: pol, before, evidence, reviewedEvidence: events.map(sourceKey), reason, comparisons: combinations, independentValidation: false };
}

/** 저장하는 판본의 타이머 초. 밤 LLM이 낸 전이는 그대로 두고 타이머 초만 이 값으로 저장한다. */
export const TIMER_SEC = 16;

/** 타이머를 쓰는 음수 중과 시청 중이 있으면 음수 중에 WATCH_EDGE를 넣는다. 그 Trigger는 음수 중의 다른 화살표에서 뺀다(한 상태 한 Trigger 한 화살표). */
function withWatchEdge(fsm: UserFsm): UserFsm {
  const from = fsm.states.find((x) => x.id === DRINKING);
  if (from?.timerSec === undefined || !fsm.states.some((x) => x.id === WATCH_EDGE.to)) return fsm;
  const next = from.next.filter(e => !isWatchCleanup(e))
    .map(e => ({ ...e, on: e.on.filter(signal => signal !== SOFA_WATCH && (e.action !== STOP_TIMER || !watchingSignal(signal))) }))
    .filter(e => e.on.length);
  return { states: fsm.states.map((x) => (x === from ? { ...x, next: [...next, WATCH_EDGE] } : x)) };
}

/** 밤 자기반성(슬라이드 「밤 자기반성」): 지금 날 판단 기록과 지금 판본으로 night.ts가 새 FSM을 한 번 만들고,
 *  타이머 초만 TIMER_SEC로 맞추고 시청 중 파악 화살표(WATCH_EDGE)를 넣어 그날 판본으로 저장한다. 낮 기록 줄은 판단마다 고른 Trigger와 LLM이 말한 상태, 그 판단에 함께 들어온 가전 Trigger다. */
export async function reflectUserFsm(llm: Pick<FsmLlm, "complete">, versions: UserFsmVersions, lists: Lists,
  o: { atMs: number; offsetMinutes?: number; lang?: Lang; timeoutMs?: number }): Promise<UserFsmVersion> {
  const rows = versions.records(versions.day());
  const day: CameraResult[] = [];
  for (const j of rows) {
    const seen = new Set<string>();
    for (const h of j.happened)
      if (h.trigger !== j.trigger && h.trigger !== TIMEOUT && !seen.has(h.t + h.trigger)) { seen.add(h.t + h.trigger); day.push({ t: h.t, trigger: h.trigger }); }
    // 타이머 끝 알람의 판단(trigger Timeout)은 카메라 결과가 아니다: 한 일(happened)만 남긴다
    if (j.trigger !== TIMEOUT) day.push({ t: j.observed_ms, trigger: j.trigger, ...(j.said_states ? { states: j.said_states } : j.said ? { state: j.said } : {}) });
  }
  const previous = versions.latest().fsm;
  const built = await buildFsm(llm, { day, happened: rows.flatMap((j) => j.happened), previous, lists: { ...lists, signals: [...new Set([...lists.signals, SOFA_WATCH])] } },
    { ...(o.offsetMinutes !== undefined ? { offsetMinutes: o.offsetMinutes } : {}), ...(o.lang ? { lang: o.lang } : {}), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
  const vacancy = tvVacancyState(previous);
  const drinkSeconds = vacancy ? previous.states.find(state => state.id === DRINKING)?.timerSec : undefined;
  const previousDeparture = vacancy && previous.states.find(state => state.id === WATCHING_TV)?.next.find(edge =>
    edge.to === vacancy.id && edge.on.includes(SOFA_DEPARTURE));
  const fsm = withWatchEdge({ states: built.fsm.states.map(state => {
    if (state.id === vacancy?.id) {
      const reserved = new Set(vacancy.next.filter(edge => edge.action === START_TIMER || edge.action === STOP_TIMER || edge.on.includes(TIMEOUT))
        .flatMap(edge => edge.on));
      const next = state.next.flatMap(edge => {
        const on = edge.on.filter(trigger => !reserved.has(trigger));
        return on.length ? [{ ...edge, on }] : [];
      });
      return { ...state, timerSec: vacancy.timerSec, timerEvidence: vacancy.timerEvidence,
        next: [...next, ...vacancy.next.filter(edge => edge.on.some(trigger => reserved.has(trigger)))] };
    }
    if (state.id === WATCHING_TV && previousDeparture && built.fsm.states.some(next => next.id === vacancy?.id) &&
        !state.next.some(edge => edge.on.includes(SOFA_DEPARTURE))) return { ...state, next: [...state.next, previousDeparture] };
    return state.timerSec === undefined || tvVacancyState({ states: [state] })
      ? state : { ...state, timerSec: state.id === DRINKING ? drinkSeconds ?? TIMER_SEC : TIMER_SEC };
  }) });
  return versions.save({ ...built, fsm: withTvVacancyTimer(fsm) }, o.atMs);
}

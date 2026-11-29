import type { ManualComparison, ManualEntry, ManualFsm, ManualObservation, ManualPolicy, ManualScores, ManualSignal, ManualVersions } from "../../contract/manual-learning.js";
import { advance, idle, sourceKey, validateManualFsm } from "./runtime.js";

type Episode = { target: string; kind: "tv" | "cup"; rows: ManualObservation[] };
function episodes(events: ManualObservation[]): Episode[] {
  const episodes: Episode[] = [];
  const current = new Map<string, Episode>();
  for (const o of events) {
    if (o.evidence.medium === "simulated") continue;
    const start = o.signal === "drinking" ? "cup" : o.signal === "watching" ? "tv" : null;
    const key = JSON.stringify([o.scene, o.target]);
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
const personalTv = (e: Episode) => after(e.rows, is("watching", "resident"), is("viewer_left", "resident"), is("tv_off", "resident"));
const personalCup = (e: Episode) => after(e.rows, is("drinking", "resident"), is("cup_left", "resident"), is("cup_in_sink", "resident"));
const carriedCup = (e: Episode) => after(e.rows, is("drinking", "resident"),
  o => o.actor === "resident" && (o.signal === "cup_carried_by_resident" || o.signal === "cup_carried"), is("cup_in_sink", "resident"));
const premature = (e: Episode) => after(e.rows, is("cup_left", "resident"), is("cup_in_sink", "performer"), is("cup_missing_on_return", "resident"));
const reuse = (e: Episode) => after(e.rows, is("cup_left", "resident"), is("cup_reused", "resident"));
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

function score(events: ManualObservation[], cases: Episode[], fsm: ManualFsm, policy: ManualPolicy) {
  const scores: ManualScores = { earlyCleanup: 0, missedHelp: 0, unnecessaryMoves: 0, unnecessaryQuestions: 0, duplicates: 0 };
  let unrecognizedPersonalCleanup = 0;
  const servedEvidence: string[] = [];
  const scenes = new Map<string, ManualObservation[]>();
  for (const o of events) {
    const list = scenes.get(o.scene) ?? [];
    list.push(o);
    scenes.set(o.scene, list);
  }
  for (const e of cases) {
    const first = e.rows[0]!;
    const all = scenes.get(first.scene) ?? [];
    const start = all.indexOf(first);
    const end = all.indexOf(e.rows.at(-1)!);
    let state = idle();
    const ids = new Set<string>();
    let cleanup = false;
    let visits = 0;
    let questions = 0;
    for (let i = 0; i <= end; i++) {
      const o = all[i]!;
      state = advance(state, fsm, policy, o);
      const d = state.decision;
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
    const counterexample = premature(e) || reuse(e);
    if (counterexample) {
      if (cleanup) scores.earlyCleanup++;
      scores.unnecessaryMoves += visits;
      scores.unnecessaryQuestions += questions;
    } else if (personalTv(e) || personalCup(e) || after(e.rows, is("cup_left", "resident"), is("cup_in_sink", "performer"))) {
      if (cleanup) servedEvidence.push(sourceKey(first));
      else scores.missedHelp++;
    }
  }
  return { scores, unrecognizedPersonalCleanup, servedEvidence };
}
const keys = ["earlyCleanup", "missedHelp", "unnecessaryMoves", "unnecessaryQuestions", "duplicates"] as const;
const dominates = (a: ManualComparison, b: ManualComparison) => a.unrecognizedPersonalCleanup <= b.unrecognizedPersonalCleanup
  && b.servedEvidence.every(id => a.servedEvidence.includes(id))
  && keys.every(k => a.scores[k] <= b.scores[k]) && (a.unrecognizedPersonalCleanup < b.unrecognizedPersonalCleanup || keys.some(k => a.scores[k] < b.scores[k]));

export function propose(records: ManualEntry[], before: ManualVersions, fsm: ManualFsm, policy: ManualPolicy) {
  const events = records.flatMap(e => e.observation && e.observation.evidence.medium !== "simulated" ? [e.observation] : []);
  const cases = episodes(events);
  const next = structuredClone(fsm);
  const candidate = structuredClone(policy);
  const reasons: string[] = [];
  const directTv = cases.filter(personalTv);
  if (!next.states.includes("watching") && directTv.length) {
    next.states.push("watching", "watch_ended");
    const delay = observedWait(directTv, "viewer_left", "viewing_area_empty") ?? observedWait(directTv, "viewer_left", "tv_off");
    next.edges.push(delay ? { from: "watching", to: "watching", signals: ["viewer_left"], action: "start_timer", delayMs: delay }
      : { from: "watching", to: "watching", signals: ["viewer_left"], action: "observe" },
      { from: "watching", to: "watching", signals: ["watching"], action: "stop_timer" },
      { from: "watching", to: "watch_ended", signals: ["viewing_area_empty"], action: "consider_tv_off" });
    reasons.push("시청 뒤 떠나 직접 끈 기록");
  }
  if (cases.some(personalCup) || cases.some(carriedCup)) {
    if (!next.states.includes("drinking")) {
      next.states.push("drinking", "drink_ended");
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["drink_finished"], action: "consider_cup_cleanup" });
    }
    if (cases.some(carriedCup) && !next.edges.some(e => e.signals.includes("cup_in_sink")))
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["cup_in_sink"], action: "observe" });
    if (cases.some(personalCup) && !next.edges.some(e => e.signals.includes("cup_left")))
      next.edges.push({ from: "drinking", to: "drink_ended", signals: ["cup_left"], action: "consider_cup_cleanup" });
    reasons.push("사용한 컵을 직접 싱크대로 옮긴 기록");
  }
  const early = cases.filter(premature);
  const returned = cases.filter(reuse);
  const separate = early.some(a => returned.some(b => a.rows[0]!.evidence.ref !== b.rows[0]!.evidence.ref));
  const leaving = next.edges.find(e => e.from === "drinking" && e.signals.includes("cup_left"));
  if (leaving && separate) {
    const delayMs = observedWait(returned, "cup_left", "cup_reused");
    if (delayMs) {
      Object.assign(leaving, { to: "drinking", action: "start_timer", delayMs });
      if (!next.edges.some(e => e.from === "drinking" && e.signals.includes("cup_reused"))) {
        next.edges.push({ from: "drinking", to: "drinking", signals: ["cup_reused"], action: "stop_timer" },
          { from: "drinking", to: "drinking", signals: ["timeout"], action: "observe" });
      }
      if (next.states.includes("watching") && !next.edges.some(e => e.from === "drinking" && e.signals.includes("watching")))
        next.edges.push({ from: "drinking", to: "watching", signals: ["watching"], action: "consider_cup_cleanup" });
      candidate.priority = ["observe_next", "inspect_cup"];
      reasons.push("도움 뒤 컵을 찾은 기록과 다른 촬영에서 같은 컵을 다시 쓴 기록");
    }
  }
  validateManualFsm(next);
  const combinations: ManualComparison[] = [];
  for (const f of ["before", "candidate"] as const) for (const p of ["before", "candidate"] as const)
    combinations.push({ fsm: f, policy: p, ...score(events, cases, f === "before" ? fsm : next, p === "before" ? policy : candidate) });
  const original = combinations[0]!;
  // Prefer one change while its extra sibling does not improve any measured decision.
  let best = original;
  for (const c of [combinations[2]!, combinations[1]!, combinations[3]!]) if (dominates(c, best)) best = c;
  const fs = best.fsm === "candidate" ? next : fsm;
  const pol = best.policy === "candidate" ? candidate : policy;
  const evidence = [...new Set(cases.filter(e => personalTv(e) || personalCup(e) || carriedCup(e) || premature(e) || reuse(e)).flatMap(e => e.rows.map(sourceKey)))];
  const reason = best === original ? ["관찰 근거 또는 기존 판본 대비 개선이 부족함"] : reasons;
  if (!directTv.length && cases.some(e => after(e.rows, is("tv_off"), is("viewer_left", "resident"))))
    reason.push("화면이 먼저 꺼진 기록으로는 자리 이탈 뒤 소등을 배울 수 없음");
  if (!directTv.length && cases.some(e => after(e.rows, is("viewer_left", "resident"), is("tv_off", "unknown"))))
    reason.push("소등한 주체가 확인되지 않음");
  if (cases.some(carriedCup) && !cases.some(personalCup))
    reason.push("사용자가 컵을 들고 정리함 · 식탁에 남기고 떠난 뒤 도움을 받은 근거는 별도 확인");
  if ((early.length || returned.length) && !separate)
    reason.push("도움 뒤의 반응과 다른 촬영에서의 재사용을 함께 확인할 근거가 부족함");
  return { fsm: fs, policy: pol, before, evidence, reviewedEvidence: events.map(sourceKey), reason, comparisons: combinations, independentValidation: false };
}

// 사용자 FSM 행동 → 실행 잇기.
// 판단 노드(src/brain/userfsm/node.ts)가 낸 /userfsm/happened를 brain 노드가 받아 그날 기록(판본 DB)에 쌓고, 행동은 UserFsmAct가
// 판단 기록(/brain/decision)·TV 끄기 요청(/brain/tv_intent)·미리 계획·실행 중 취소로 바꾼다. 밤에는 그날 기록으로 새 판본을 만든다.
import { join } from "node:path";
import { ACTION_TASKS, LISTS } from "../../brain/keyword/lists.js";
import { FsmLlm, fsmLlmSettings, reflectUserFsm, SOFA_DEPARTURE, TIMEOUT, tvVacancyState, UserFsmAct, UserFsmVersions,
  WATCHING_DONE, WATCHING_TV, type FsmJudgment, type UserFsmVersion } from "../../brain/index.js";
import { checkDecision } from "../../act/index.js";
import type { HomeCore } from "./core.js";
import { UserFsmTv } from "./userfsm-tv.js";

export function hasLearnedTvOff(core: HomeCore): boolean {
  return core.userFsm.states.some(state => state.next.some(edge => edge.action === "turn off tv"));
}

/** 판본 DB를 열고 지금 판본을 판단 노드 FSM으로 둔다. 실행 추적(core.tracker)을 만든 뒤, 노드를 띄우기 전에 부른다. */
export function startUserFsmAct(core: HomeCore): void {
  const { ctx } = core;
  const versions = new UserFsmVersions(join(ctx.runtimeDir, "userfsm.db"), core.twin.home.id);
  core.userFsmVersions = versions;
  core.userFsm = versions.migrateTvVacancyTimer(core.nowMs()).fsm;
  core.userFsmTv = new UserFsmTv({
    now: () => core.nowMs(),
    current: () => core.brainMirror?.view() ?? core.view(),
    source: at => {
      const phone = core.phone;
      const evidence = phone?.cameraInput("live:" + core.epoch.boot, at).evidence;
      return evidence?.medium === "phone" ? evidence.ref : evidence ? phone?.videoRun(evidence) : undefined;
    },
    power: device => ctx.env.NOONCHI_VIDEO_EXECUTION === "1"
      ? core.manualTv?.recordedStamp(device) : core.signals?.powerStamp(device),
    vacancy: observation => {
      const judge = core.userFsmNode?.judge;
      return judge?.tvVacancy(observation) ?? false;
    },
    offer: (job, signal, observedAt) => {
      const rev = core.brainMirror?.rev() ?? 0;
      const sent = core.out.brain?.push("/brain/tv_intent", { ...job, op: "offer", source: "manual_fsm", kind: "tv_off",
        rev, goal_id: null });
      if (sent && core.trace) {
        const vacancy = signal.device_id ? undefined : core.trace.tvEvidence({ device_id: job.target_id, signal: "viewing_area_empty", observed_ms: observedAt }, job.id);
        core.trace.userFsmSelection(signal, { request_id: job.id, object_id: job.target_id }, ACTION_TASKS["turn off tv"], core.nowMs(), vacancy?.id);
      }
      return !!sent;
    },
    withdraw: id => { core.out.brain?.push("/brain/tv_intent", { op: "withdraw", id, rev: core.brainMirror?.rev() ?? 0 }); },
  });
  core.userFsmAct = new UserFsmAct({
    view: () => core.view()!,
    now: () => core.nowMs(),
    fsm: () => core.userFsm,
    version: () => versions.latest().version,
    submit: (decision, signal) => {
      const world = core.view();
      if (!world || !core.out.brain) return;
      const check = checkDecision({ decision, tasks: decision.tasks!, world, nowMs: core.nowMs(), placed: core.tracker?.placed() });
      if (!check.ok) {
        ctx.log(`[userfsm] 판단 기록을 내지 않음(${decision.action}): ${check.reason}`);
        return;
      }
      const sent = core.out.brain.push("/brain/decision", { decision, rev: core.brainMirror?.rev() ?? 0, check, at_ms: decision.atMs });
      if (sent && decision.action) core.trace?.userFsmSelection(signal, { decision_id: decision.id, object_id: decision.manualCup?.target }, decision.action, decision.atMs);
    },
    prepare: (decision, surface) => core.tracker?.prepareManualCup(decision, surface),
    cancel: (c) => core.tracker?.cancelFsmCup(c.kind),
    tvOff: (id, signal, observedMs) => {
      if (signal.trigger === TIMEOUT && signal.device_id && tvVacancyState(core.userFsm))
        core.userFsmTv?.request(id, signal);
      else core.userFsmTv?.select(id, signal, observedMs);
    },
    notice: (id, text) => core.tracker?.fsmNotice(id, text),
  });
}

/** 판단 한 번: 그날 기록에 쌓고 행동을 실행 쪽으로 낸다. */
export function onUserFsmJudgment(core: HomeCore, j: FsmJudgment & { timer_end_ms?: number; timer_ends?: Record<string, number> }): void {
  const end = j.timer_end_ms ?? null;
  const ends = j.timer_ends;
  if (end !== core.userFsmTimerEnd || JSON.stringify(ends) !== JSON.stringify(core.userFsmTimerEnds)) {
    core.userFsmTimerEnd = end;
    core.userFsmTimerEnds = ends;
    core.app?.broadcast(userFsmTimerSnapshot(core));
  }
  core.userFsmVersions?.record(j);
  if (j.sofa_viewing) core.userFsmTv?.photo({ at_ms: j.sofa_viewing.t, sofa_viewing: j.sofa_viewing.observation, proof: null });
  if (j.trigger === "sat down(sofa)") core.userFsmTv?.reentered(j.observed_ms);
  if (tvVacancyState(core.userFsm) && j.happened.some(h =>
    h.trigger === SOFA_DEPARTURE && h.kind === "move" && h.from === WATCHING_TV && h.to === WATCHING_DONE))
    core.userFsmTv?.depart(j.observed_ms);
  core.userFsmAct?.judgment(j);
}

export function userFsmTimerSnapshot(core: HomeCore) {
  return { type: "userfsm_timer" as const, end_ms: core.userFsmTimerEnd, now_ms: core.nowMs(),
    ...(core.userFsmTimerEnds ? { timer_ends: core.userFsmTimerEnds } : {}) };
}

export function userFsmTvAllowed(core: HomeCore, job: { id: string; target_id: string; until_ms: number }): boolean {
  return core.userFsmTv?.permits(job) === true;
}

/** 밤 자기반성: 그날 기록으로 night.ts를 한 번 불러 새 판본을 저장하고, 다음 판단부터 그 판본으로 돈다. */
export async function userFsmNight(core: HomeCore, llm: Pick<FsmLlm, "complete"> = new FsmLlm(fsmLlmSettings(core.ctx.env))): Promise<UserFsmVersion> {
  const versions = core.userFsmVersions;
  if (!versions) throw new Error("사용자 FSM 판본 DB가 없어요.");
  const saved = await reflectUserFsm(llm, versions, LISTS,
    { atMs: core.nowMs(), offsetMinutes: core.ctx.history.db.offsetMinutes, lang: "en" });
  core.userFsm = saved.fsm;
  return saved;
}

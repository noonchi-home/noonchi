// 사용자 FSM 행동 → 실행 잇기(plans/2026-12-03-switch-to-userfsm.md W2-2·W2-3).
// 판단 노드(src/brain/userfsm/node.ts)가 낸 /userfsm/happened를 brain 노드가 받아 그날 기록(판본 DB)에 쌓고, 행동은 UserFsmAct가
// 판단 기록(/brain/decision)·TV 끄기 요청(/brain/tv_intent)·미리 계획·실행 중 취소로 바꾼다. 밤에는 그날 기록으로 새 판본을 만든다.
import { join } from "node:path";
import { LISTS } from "../../brain/keyword/lists.js";
import { FsmLlm, fsmLlmSettings, reflectUserFsm, UserFsmAct, UserFsmVersions, type FsmJudgment, type UserFsmVersion } from "../../brain/index.js";
import { checkDecision } from "../../act/index.js";
import { HOUSEHOLD_KINDS } from "../../devices/kinds.js";
import type { HomeCore } from "./core.js";

/** FSM이 낸 TV 끄기 요청의 기한(ms). 매니저·실행이 이 안에 받아야 한다. */
const TV_OFF_MS = 12_000;

/** 판본 DB를 열고 지금 판본을 판단 노드 FSM으로 둔다. 실행 추적(core.tracker)을 만든 뒤, 노드를 띄우기 전에 부른다. */
export function startUserFsmAct(core: HomeCore): void {
  const { ctx } = core;
  const versions = new UserFsmVersions(join(ctx.runtimeDir, "userfsm.db"), core.twin.home.id);
  core.userFsmVersions = versions;
  core.userFsm = versions.latest().fsm;
  const tvId = () => [...core.specOf].find(([, s]) => s.kind === HOUSEHOLD_KINDS.viewerPower)?.[0];
  core.userFsmAct = new UserFsmAct({
    view: () => core.view()!,
    now: () => core.nowMs(),
    fsm: () => core.userFsm,
    version: () => versions.latest().version,
    submit: (decision) => {
      const world = core.view();
      if (!world || !core.out.brain) return;
      const check = checkDecision({ decision, tasks: decision.tasks!, world, nowMs: core.nowMs(), placed: core.tracker?.placed() });
      if (!check.ok) {
        ctx.log(`[userfsm] 판단 기록을 내지 않음(${decision.action}): ${check.reason}`);
        return;
      }
      core.out.brain.push("/brain/decision", { decision, rev: core.brainMirror?.rev() ?? 0, check, at_ms: decision.atMs });
    },
    prepare: (decision, surface) => core.tracker?.prepareManualCup(decision, surface),
    cancel: (c) => core.tracker?.cancelFsmCup(c.kind),
    tvOff: (id) => {
      const target = tvId();
      if (!target || !core.out.brain) return;
      const until = core.nowMs() + TV_OFF_MS;
      core.userFsmTv = { id, target, until };
      core.out.brain.push("/brain/tv_intent", { op: "offer", source: "manual_fsm", kind: "tv_off", id, rev: core.brainMirror?.rev() ?? 0,
        until_ms: until, target_id: target, goal_id: null });
    },
    notice: (id, text) => core.tracker?.fsmNotice(id, text),
  });
}

/** 판단 한 번: 그날 기록에 쌓고 행동을 실행 쪽으로 낸다. */
export function onUserFsmJudgment(core: HomeCore, j: FsmJudgment): void {
  core.userFsmVersions?.record(j);
  core.userFsmAct?.judgment(j);
}

/** 사용자 FSM이 낸 TV 끄기 요청이면 허락한다(FSM이 게이트다). */
export function userFsmTvAllowed(core: HomeCore, job: { id: string; target_id: string; until_ms: number }): boolean {
  const issued = core.userFsmTv;
  return !!issued && issued.id === job.id && issued.target === job.target_id && core.nowMs() < job.until_ms;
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

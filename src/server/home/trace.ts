import { TRACE_TEXT } from "../../act/labels.js";
import { QUESTION_CHOICES } from "../../act/prompts.js";
import { taskOf } from "../../act/tasks.js";
import type { AttemptKey, EvidenceRef } from "../../contract/assistance.js";
import type { AssistanceAttempt, AssistanceExecution } from "../../contract/assistance-outcome.js";
import type { Command, DeviceState } from "../../contract/devices.js";
import type { RemoteEvent } from "../../contract/ir.js";
import type { PendingGoal } from "../../contract/goal.js";
import type { PlannedCommand } from "../../contract/phone.js";
import type { PlanStep, PlanView } from "../../contract/plan.js";
import type { AgentStep, AgentStepKind } from "../../contract/plan-work.js";
import type { Body } from "../../bus/index.js";
import type { TraceEvent, TraceOutput, TraceRefs, TraceState, TraceTarget } from "../../contract/trace.js";
import type { WorldChange, WorldView } from "../../contract/world.js";
import { kindEntry } from "../../devices/kinds.js";
import type { TvOfferNote } from "../../goal/index.js";
import type { TvHabitEvent } from "../../contract/tv-habit.js";
import { TRACE_OUTPUT, TraceJournal } from "../../record/index.js";
import { ACTIVITY_SHORT, OBJECT_NAME, RULE_IF } from "../../world/labels.js";
import { ALIGN, cupRuleOf, TIMEOUT } from "../../brain/index.js";
import { becameKey, deviceText, type PlaneSurface } from "../../world/index.js";
import type { FsmSelectionCause, FsmTimerTrace, UserFsmJudgment } from "../../contract/userfsm.js";
import { TV_VACANCY_EMPTY } from "../../shared/userfsm.js";
import { APPLIANCE_TRIGGERS, SPEECH_TRIGGERS } from "../../brain/keyword/lists.js";
import { evidenceLine, evidenceText, triggerText, userStateText, USER_FSM_TRACE_TEXT } from "../../brain/userfsm/labels.js";
import { traceDeviceCommand } from "./device-trace.js";

const goalPrep = { waiting: "goal_armed", planning: "goal_planning", ready: "goal_ready", failed: "failed" } satisfies Record<PendingGoal["prep"], TraceOutput>;
const goalState = { checking: "goal_checking", fired: "goal_fired", used: "goal_used", dropped: "goal_dropped" } as const;
const activityResult = { done: "activity_done", cancelled: "activity_cancelled", failed: "activity_failed" } satisfies Record<AssistanceExecution, TraceOutput>;
const attemptId = (key: AttemptKey) => JSON.stringify([key.boot, key.homeEpoch, key.attemptId]);
/** 크기를 묶은 기억: 오래된 것부터 버린다. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  if (map.size > 240) map.delete(map.keys().next().value!);
}

const fsmSignalKey = (signal: FsmSelectionCause) => JSON.stringify([signal.t, signal.trigger, signal.device_id]);
const timerRemaining = (label: string, sec?: number) => sec === undefined ? label : `${label} · ${sec}초 남음`;
const stepEvents = { go: "move", pick: "pick", place: "place", do: "work", ask: "work", say: "work", wait: "work", device: "work" } satisfies Record<AgentStepKind, TraceEvent>;
const stepResults = { go: "move_done", pick: "step_done", place: "place_done", do: "step_done", ask: "question_answered", say: "notice_sent", wait: "condition_met", device: "device_step_done" } satisfies Record<AgentStepKind, TraceOutput>;
const choiceLabels = new Map(Object.values(QUESTION_CHOICES).flat().map(({ id, label }) => [id, label]));
const phoneReasonText = { retry: "단계 시간 초과", leftover: "컵에 남은 음료", timer: "타이머 대기", completion: "활동 완료" } as const;
const tvEvidenceOutput = { watching: "viewer_watching", viewer_present: "viewer_present", viewer_left: "viewer_left", viewing_area_empty: "viewing_area_empty" } satisfies Record<Body<"/goal/tv_evidence">["signal"], TraceOutput>;

function deviceCommandText(command: Command): string {
  switch (command.type) {
    case "on": return "켜기";
    case "off": return "끄기";
    case "level": return `${command.percent}%`;
    case "climate": return [command.mode, command.setpointC === undefined ? undefined : `${command.setpointC}°C`, command.fan].filter(Boolean).join(" · ");
    case "covering": return `열림 ${command.openPercent}%`;
    case "lock": return "잠그기";
    case "unlock": return "잠금 해제";
    case "start": return "시작";
    case "stop": return "정지";
    case "pause": return "일시 정지";
    case "valve": return command.open ? "물 틀기" : "물 잠그기";
  }
}

export class HomeTrace extends TraceJournal {
  private goalMark = "";
  /** 사용자 FSM이 마지막으로 받은 Trigger(무시한 것도). LLM 상태 맞춤(align)으로 옮긴 판단 줄의 입력이다. */
  private lastFsmTrigger: string | null = null;
  private readonly fsmCauses = new Map<string, string>();
  private readonly commands = new Map<string, { id: string; kind: AgentStepKind; answer?: string }>();
  private readonly questions = new Map<string, { id: string; step: string }>();
  private readonly settled = new Set<string>();
  private readonly deviceValues = new Map<string, Map<string, unknown>>();
  private readonly deviceConnection = new Map<string, "device_online" | "device_offline" | "device_no_signal">();
  private readonly contexts = new Map<string, TraceRefs>();
  private readonly goalAnchors = new Map<string, string>();
  private readonly attempts = new Map<string, TraceRefs>();
  private readonly evidence = new WeakMap<WorldChange, { id: string; ref: EvidenceRef }>();
  private readonly frameDepartures = new Map<number, { id: string; ref: EvidenceRef }>();
  /** 목표마다 사람이 떠난 때, 계획마다 첫 명령을 시작한 때: 활동 종료 줄의 첫 명령 시간. */
  private readonly goneAt = new Map<string, number>();
  private readonly firstCommands = new Map<string, number>();
  /** 열린 TV 규칙 「끄기 실행」(가전 id → 줄 id·요청 id)과 그동안 온 그 가전의 전원 변화: 실행 줄이 닫힌 뒤 같은 활동에 낸다. */
  private readonly runs = new Map<string, { row: string; request: string; held: (() => void)[] }>();
  objects?: () => WorldView["objects"];
  surfaces?: () => PlaneSurface[];

  goal(g: PendingGoal): void {
    const output = g.status === "armed" ? goalPrep[g.prep] : goalState[g.status];
    const refs = { goal_id: g.id, ...(g.object ? { object_id: g.object } : {}) };
    this.rememberContext(g.id, refs);
    if (g.gone_ms !== null) remember(this.goneAt, g.id, g.gone_ms);
    const mark = g.id + ":" + output;
    if (mark === this.goalMark) return;
    this.goalMark = mark;
    const departure = g.departure_rev === undefined ? undefined : this.frameDepartures.get(g.departure_rev);
    // 식사 목표가 다른 활동을 확인함(다음 활동 관찰 뒤 발동): 「사용자 활동 변화 · 식사 → TV 시청」, 그 밖의 발동은 사용자 자리 이탈
    const confirmed = g.status === "fired" && !!g.meal && !!g.next_state;
    const observation = confirmed
      ? this.event("activity_changed", { ...refs, evidence: departure?.ref }, "changed", departure?.id, { personFrom: g.use ?? g.state, personState: g.next_state })
      : g.status === "fired" ? this.event("person_left", { ...refs, evidence: departure?.ref }, "goal_fired", departure?.id) : undefined;
    // 다음 활동 관찰 목표(자리에 없음 → 다른 활동 컵 치우기)가 확인을 시작하면 그 첫 선택(⑤ 「컵 사용 종료 여부 미확정 → 사용자의 다음 활동 관찰」)
    if (g.status === "checking" && cupRuleOf(g.state, { to: null, on: g.trigger, action: g.action }) === "cup_after_next")
      this.event("wait", refs, "waiting", undefined, { cupRule: "cup_after_next" });
    const target = { action: g.action, destination: g.meal?.surface, ...(g.status === "dropped" && g.reason ? { goalDrop: g.reason } : {}) };
    if (g.status === "armed" && !this.goalAnchors.has(g.id)) {
      const anchor = this.retain("goal", refs, output, target);
      if (anchor) this.goalAnchors.set(g.id, anchor.id);
    } else {
      this.event("goal", refs, confirmed ? "goal_confirmed" : output, observation?.id, target);
    }
    if (g.status === "dropped") this.dropAnchor(g.id);
  }

  ended({ key, action, startedMs }: AssistanceAttempt, execution: AssistanceExecution, endedMs: number): void {
    const id = attemptId(key);
    const context = this.attempts.get(id);
    if (!context) return;
    this.attempts.delete(id);
    const rows = this.snapshot().rows.reverse();
    const last = rows.find(row => context.plan_id ? row.refs.plan_id === context.plan_id
      : context.decision_id && row.refs.decision_id === context.decision_id);
    const cause = last && ((last.kind === "EXECUTION" && last.refs.step_id && last.state === execution) ||
      (last.kind === "GUARDRAIL" && execution !== "done")) ? last.id : undefined;
    const gone = context.goal_id ? this.goneAt.get(context.goal_id) : undefined;
    const first = context.plan_id ? this.firstCommands.get(context.plan_id) : undefined;
    const firstCommandMs = gone !== undefined && first !== undefined && first >= gone ? first - gone : undefined;
    this.terminal("activity_result", { ...context, attempt: key }, execution, activityResult[execution], startedMs, endedMs, cause,
      { action, ...(firstCommandMs !== undefined ? { firstCommandMs } : {}) });
    if (context.goal_id) this.dropAnchor(context.goal_id);
  }

  userFsm(j: UserFsmJudgment, timers?: readonly FsmTimerTrace[]): void {
    let lastTrigger: string | null = null;
    let causeId: string | undefined;
    let timerIndex = 0;
    for (let i = 0; i <= j.happened.length; i++) {
      let start: Extract<FsmTimerTrace, { kind: "timer_start" }> | undefined;
      while (timers?.[timerIndex]?.before === i) {
        const timer = timers[timerIndex++]!;
        if (timer.kind === "timer_start") start = timer;
        else {
          const evidence = timer.device_id && timer.kind === "timer_end"
            ? this.tvEvidence({ device_id: timer.device_id, signal: "viewing_area_empty", observed_ms: timer.t }, undefined, timer.frame_id) : undefined;
          const row = this.terminal("fsm_move", { timer_activity: timer.activity, object_id: timer.device_id },
            "done", "changed", timer.t, timer.t, evidence?.id, { fsm: timer.kind, timerSec: Math.round(timer.remainingMs / 1000) });
          if (row && (timer.kind === "timer_end" || timer.kind === "timer_defer")) {
            remember(this.fsmCauses, fsmSignalKey({ t: timer.t, trigger: TIMEOUT, device_id: timer.device_id }), row.id);
          }
        }
      }
      const h = j.happened[i];
      if (!h) break;
      const key = fsmSignalKey(h);
      if (h.trigger !== ALIGN && key !== lastTrigger) {
        lastTrigger = key;
        if (h.trigger === TIMEOUT) {
          causeId = this.fsmCauses.get(key);
        } else if (h.trigger === TV_VACANCY_EMPTY && h.device_id) {
          causeId = this.tvEvidence({ device_id: h.device_id, signal: "viewing_area_empty", observed_ms: h.t }, undefined, h.frame_id)?.id;
        } else if (h.viewing) {
          const power = this.fsmCauses.get(fsmSignalKey({ t: h.viewing.power_on_ms, trigger: "tv on" }));
          causeId = this.event("fsm_move", {}, "changed", power,
            { fsm: "check", trigger: h.trigger, verifiedSofaViewing: true })?.id;
        } else {
          this.lastFsmTrigger = h.trigger;
          causeId = this.event("trigger", h.device_id ? { object_id: h.device_id } : {}, "changed", undefined, {
            trigger: h.trigger, ...(h.trigger === j.trigger && j.evidence ? { triggerEvidence: j.evidence } : {}),
          })?.id;
        }
        if (causeId) remember(this.fsmCauses, key, causeId);
      }
      const trigger = h.trigger === ALIGN ? this.lastFsmTrigger ?? undefined : h.trigger;
      const why = { trigger, ...(h.viewing ? { verifiedSofaViewing: true as const } : {}) };
      if ((h.kind === "move" || h.kind === "align") && h.to) {
        this.event("fsm_move", { previous_state: h.from }, "changed", causeId, { ...why, fsm: "move", personFrom: h.from, personState: h.to });
      } else if (h.kind === "timer_start") {
        const end = (h.activity !== undefined ? j.timer_ends?.[h.activity] : undefined) ?? j.timer_end_ms;
        const remainingMs = start?.remainingMs ?? (end === undefined ? undefined : end - h.t);
        this.terminal("fsm_move", { timer_activity: start?.activity ?? h.activity, object_id: h.device_id }, "done", "changed",
          h.t, h.t, causeId, { ...why, fsm: "timer_start", timerSec: remainingMs === undefined ? undefined : Math.round(remainingMs / 1000) });
      } else if (h.kind === "timer_stop") {
        this.terminal("fsm_move", { timer_activity: h.activity ?? (h.viewing ? "drinking" : undefined), object_id: h.device_id },
          "done", "changed", h.t, h.t, causeId, { ...why, fsm: "timer_stop" });
      }
    }
  }

  userFsmSelection(signal: FsmSelectionCause, refs: TraceRefs, action: string, atMs: number, causeId?: string): void {
    this.terminal("fsm_move", refs, "done", "selected", atMs, atMs, causeId ?? this.fsmCauses.get(fsmSignalKey(signal)),
      { fsm: "action", trigger: signal.trigger, ...(signal.viewing ? { verifiedSofaViewing: true } : {}), action });
  }

  private dropAnchor(goal: string): void {
    const anchor = this.goalAnchors.get(goal);
    if (anchor) this.release(anchor);
    this.goalAnchors.delete(goal);
  }

  changes(changes: readonly WorldChange[], rev?: number): void {
    for (const change of changes) {
      if (!change.meaningful) continue;
      const ref = { source: "world_change", subjectId: change.subject, observedMs: change.at_ms, originId: "" };
      const contents = change.kind === "state" && (change.state === "empty" || change.state === "has_contents");
      const target = { observation: { kind: change.kind, subject: change.subject, state: change.state,
        ...(contents ? { observed_ms: change.at_ms } : {}) } };
      let row;
      if (change.kind === "person_gone" || change.kind === "person_room" || change.kind === "person_appeared" || change.kind === "person_state") {
        const output = change.kind === "person_gone" ? "person_not_seen" : change.kind === "person_appeared" ? "person_seen"
          : change.kind === "person_room" ? "person_room_changed" : "changed";
        row = this.event("person_changed", {}, output, undefined, target);
      } else if (change.kind === "heard") {
        row = this.event("heard", {}, "speech_heard");
      } else if (["appeared", "gone", "state", "fixture", "out_of_view", "back_in_view"].includes(change.kind)) {
        row = this.event("object_changed", { object_id: change.subject }, "changed", undefined, target);
      }
      if (row) {
        const source = { id: row.id, ref: { ...ref, originId: row.id } };
        this.evidence.set(change, source);
        if (change.kind === "person_gone" && rev !== undefined) {
          this.frameDepartures.set(rev, source);
          if (this.frameDepartures.size > 240) this.frameDepartures.delete(this.frameDepartures.keys().next().value!);
        }
      }
    }
  }

  observationOf(change: WorldChange): EvidenceRef | undefined {
    return this.evidence.get(change)?.ref;
  }

  /** requestId: 그 전원 변화를 낸 명령 id(전원 도장, src/server/home/devices.ts). 없고 그 가전의 TV 규칙 끄기 실행이 열려 있으면 그 요청이다.
   *  who: 사람이 리모컨 전원 단추로 바꿈(출력 「사용자가 끔」·「사용자가 켬」, 원인은 그 리모컨 누름 줄). */
  device(state: DeviceState, kind: string | undefined, initial = false, requestId?: string, who?: { by: "resident"; causeId?: string }): void {
    const entry = kindEntry(kind);
    if (!kind || !entry) return;
    const connection = state.signal === "none" ? "device_no_signal" : state.online ? "device_online" : "device_offline";
    const previousConnection = this.deviceConnection.get(state.id);
    this.deviceConnection.set(state.id, connection);
    if (!initial && previousConnection && previousConnection !== connection) this.event("device", { object_id: state.id }, connection, undefined, { device: kind });
    const attrs = new Set([...(entry.profile.control?.attrs ?? []), ...entry.profile.sensors]);
    const prior = this.deviceValues.get(state.id) ?? new Map();
    this.deviceValues.set(state.id, prior);
    for (const attr of attrs) {
      const value = state.twin[attr];
      const key = becameKey(attr, value);
      if (!key) continue;
      if (!initial && previousConnection && prior.get(attr) !== value) {
        const run = attr === "power" ? this.runs.get(state.id) : undefined;
        const request = attr === "power" ? requestId ?? run?.request : undefined;
        const user = attr === "power" && who?.by === "resident" && (value === "off" || value === "on") ? who : undefined;
        const emit = () => this.event("device", { object_id: state.id, ...(request ? { request_id: request } : {}) },
          user ? (value === "off" ? "user_off" : "user_on") : "changed", user?.causeId, { device: kind, ...(user ? {} : { deviceState: key }) });
        if (run) run.held.push(emit);
        else emit();
      }
      prior.set(attr, value);
    }
  }

  /** TV 규칙이 끄기 요청을 낸 근거: 사용자 퇴장(빈 자리 시작) → 시청 자리 비어 있음(근거·이어진 시간) → TV 켜짐 확인. 요청 id로 「끄기 실행」과 한 활동이다. */
  tvOffer(n: TvOfferNote, kind: string | undefined): void {
    const refs = { request_id: n.offer.id, object_id: n.offer.target_id };
    this.terminal("viewer_left", refs, "done", "viewer_left", n.since, n.since);
    this.terminal("seat_empty", refs, "done", "seat_empty", n.since, n.at, undefined, { by: n.by, emptyMs: n.at - n.since });
    this.event("tv_on_seen", refs, "screen_on", undefined, kind ? { device: kind } : undefined);
  }

  tvEvidence(e: Pick<Body<"/goal/tv_evidence">, "device_id" | "signal" | "observed_ms">, requestId?: string, frameId?: string) {
    const evidence: EvidenceRef | undefined = frameId ? {
      source: "photo", subjectId: e.device_id, observedMs: e.observed_ms, originId: frameId,
    } : undefined;
    return this.terminal("tv_evidence", { object_id: e.device_id, ...(requestId ? { request_id: requestId } : {}), evidence },
      "done", tvEvidenceOutput[e.signal], e.observed_ms, e.observed_ms);
  }

  /** TV 시청 종료(관찰 학습 중 TV ①): 「시청 종료 · <시청 구역> → 자리 떠남」, 다음 방이 하나로 정해지면 「사용자 이동 · <TV 방> → <그 방>」. 이름은 저장된 구역·방 이름. */
  tvHabit(e: TvHabitEvent, place: { zone: string | null; room: string | null; to: string | null }): void {
    const refs = { request_id: e.originId, object_id: e.device };
    this.terminal("watch_end", refs, "done", "viewer_left", e.atMs, e.atMs, undefined, place.zone ? { place: place.zone } : undefined);
    if (place.room && place.to) this.terminal("person_moved", refs, "done", "person_room_changed", e.atMs, e.atMs, undefined, { place: place.room, placeTo: place.to });
  }

  /** 리모컨 사건: 허브가 쏜 단추(TOOL 리모컨 신호)·사람이 누른 등록 단추(OBSERVATION 리모컨 누름). 단추 이름(사용자 글)은 싣지 않는다. */
  remote(e: RemoteEvent, kind: string | undefined) {
    const target = kind ? { device: kind } : undefined;
    if (e.kind === "sent") return this.terminal("remote_sent", { object_id: e.device }, "done", "remote_signal_sent", e.at_ms, e.at_ms, undefined, target);
    return this.event("remote_pressed", { object_id: e.device }, "remote_key_pressed", undefined, target);
  }

  override event(event: TraceEvent, refs: TraceRefs, output: TraceOutput, causeId?: string, target?: TraceTarget) {
    return super.event(event, { ...this.context(refs), ...refs }, output, causeId, target);
  }

  override link(from: TraceRefs, to: TraceRefs): void {
    const resolved = { ...this.context(to), ...to };
    const id = from.attempt ? attemptId(from.attempt) : undefined;
    const refs = { ...(id ? this.attempts.get(id) : undefined), ...resolved, ...from };
    for (const key of [from.plan_id, from.decision_id, from.goal_id]) if (key) this.rememberContext(key, refs);
    if (id) this.attempts.set(id, refs);
    super.link(from, resolved);
  }

  override start(event: TraceEvent, refs: TraceRefs = {}, atMs?: number, target?: TraceTarget): string {
    const id = super.start(event, { ...this.context(refs), ...refs }, atMs, target);
    if (event === "tv_off_run" && id && refs.object_id && refs.request_id) this.runs.set(refs.object_id, { row: id, request: refs.request_id, held: [] });
    return id;
  }

  override finish(id: string, state: Exclude<TraceState, "pending">, output: TraceOutput, atMs?: number, causeId?: string, evidence?: EvidenceRef, target?: TraceTarget): void {
    super.finish(id, state, output, atMs, causeId, evidence, target);
    for (const [device, run] of this.runs) {
      if (run.row !== id) continue;
      this.runs.delete(device);
      for (const emit of run.held) emit();
    }
  }

  command(cmd: PlannedCommand, step: PlanStep, kind: AgentStepKind | undefined = cmd.kind): void {
    if (!kind || step.status !== "active") return;
    const destination = cmd.target?.id ?? step.target?.objectId;
    this.startStep(cmd.id, cmd.step, kind, step.started_ms,
      { destination, ...(kind === "ask" ? { choices: cmd.choices.map(choice => choice.id) } : {}) }, true);
  }

  internalStep(plan: string, step: AgentStep, atMs: number, device?: string): void {
    this.startStep(plan, step.id, step.kind, atMs, {
      destination: step.target ?? undefined, object: step.device?.deviceId, device,
      deviceCommand: step.device ? traceDeviceCommand(step.device.tool, step.device.deviceId, step.device.args) : undefined,
      ...(step.kind === "wait" ? { timerSec: Math.round(step.timeoutMs / 1000) } : {}),
    });
  }

  stepAnswer(plan: string, step: string, choice: string): void {
    const question = this.questions.get(plan);
    if (question?.step === step) {
      this.questions.delete(plan);
      this.finish(question.id, "done", "question_answered", undefined, undefined, undefined, { step: "ask", choices: [choice] });
      return;
    }
    const current = this.commands.get(JSON.stringify([plan, step]));
    if (current?.kind === "ask") current.answer = choice;
  }

  question(command: PlannedCommand, atMs: number): void {
    const previous = this.questions.get(command.id);
    if (previous?.step === command.step) return;
    if (previous) this.finish(previous.id, "cancelled", "stopped", atMs);
    const phoneReason = command.step.endsWith(":again") ? "retry" : command.step.endsWith(":leftover") ? "leftover" : undefined;
    const id = this.start("work", { plan_id: command.id, step_id: command.step }, atMs,
      { step: "ask", phoneReason, choices: command.choices.map(choice => choice.id) });
    if (id) remember(this.questions, command.id, { id, step: command.step });
  }

  notice(command: PlannedCommand, atMs: number): void {
    const key = JSON.stringify([command.id, command.step]);
    if (this.settled.has(key)) return;
    this.settle(key);
    const phoneReason = command.id.startsWith("wait:") ? "timer" : command.id.startsWith("done:") ? "completion" : undefined;
    this.terminal("work", { request_id: command.id, step_id: command.step }, "done", "notice_sent", atMs, atMs, undefined, { step: "say", phoneReason });
  }

  private startStep(plan: string, step: string, kind: AgentStepKind, atMs: number | undefined,
    target: TraceTarget & { object?: string }, command = false): void {
    const key = JSON.stringify([plan, step]);
    if (this.commands.has(key) || this.settled.has(key)) return;
    const context = this.context({ plan_id: plan });
    if (kind === "pick" && target.destination) this.rememberContext(plan, { ...context, object_id: target.destination });
    const object_id = target.object ?? (kind === "pick" ? target.destination : context?.object_id);
    const id = this.start(stepEvents[kind], { plan_id: plan, step_id: step, ...(object_id ? { object_id } : {}) }, atMs, { ...target, step: kind });
    if (command && atMs !== undefined && !this.firstCommands.has(plan)) remember(this.firstCommands, plan, atMs);
    this.commands.set(key, { id, kind });
    if (this.commands.size > 240) this.commands.delete(this.commands.keys().next().value!);
  }

  plan(plan: PlanView): void {
    for (const step of plan.steps) {
      if (step.status === "pending" || step.status === "active") continue;
      const key = JSON.stringify([plan.id, step.id]);
      const current = this.commands.get(key);
      if (!current) continue;
      this.commands.delete(key);
      this.settle(key);
      const state = step.status === "skipped" ? "cancelled" : step.status;
      const output = state === "failed" ? "failed" : state === "cancelled" ? "stopped" : stepResults[current.kind];
      this.finish(current.id, state, output, step.ended_ms, undefined, undefined,
        current.answer ? { step: "ask", choices: [current.answer] } : undefined);
    }
    const question = this.questions.get(plan.id);
    if (!question || plan.status === "planned" || plan.status === "running") return;
    this.questions.delete(plan.id);
    this.finish(question.id, plan.status === "failed" ? "failed" : "cancelled", plan.status === "failed" ? "failed" : "stopped");
  }

  private settle(key: string): void {
    this.settled.add(key);
    if (this.settled.size > 240) this.settled.delete(this.settled.values().next().value!);
  }

  private context(refs: TraceRefs): TraceRefs | undefined {
    const key = refs.plan_id ?? refs.decision_id ?? refs.goal_id;
    return key ? this.contexts.get(key) : undefined;
  }

  private rememberContext(key: string, refs: TraceRefs): void {
    this.contexts.set(key, refs);
    if (this.contexts.size > 480) this.contexts.delete(this.contexts.keys().next().value!);
  }

  protected override describe(event: TraceEvent, refs: TraceRefs, target?: TraceTarget, said?: string): { input?: string; output?: string } {
    if (event === "trigger" && target?.trigger) {
      const evidence = evidenceText(target.triggerEvidence);
      const t = target.trigger;
      const input = evidence ? evidenceLine(evidence) : (APPLIANCE_TRIGGERS as readonly string[]).includes(t) ? USER_FSM_TRACE_TEXT.appliance
        : Object.hasOwn(SPEECH_TRIGGERS, t) ? "음성" : undefined;
      return { ...(input ? { input } : {}), output: triggerText(t) };
    }
    if (event === "fsm_move" && target?.fsm) {
      const input = target.verifiedSofaViewing ? USER_FSM_TRACE_TEXT.viewing
        : target.trigger ? triggerText(target.trigger) : target.personFrom ? userStateText(target.personFrom)
        : refs.timer_activity === "watching_tv" ? "TV \uc2dc\uccad \uad6c\uc5ed"
        : refs.timer_activity ? userStateText(`${refs.timer_activity} ongoing`) : USER_FSM_TRACE_TEXT.timer;
      switch (target.fsm) {
        case "move": return { input, output: target.personState && userStateText(target.personState) };
        case "check": return { input, output: target.trigger && triggerText(target.trigger) };
        case "action": return { input, output: target.action };
        case "timer_start": return { input, output: target.timerSec === undefined ? "타이머 시작" : USER_FSM_TRACE_TEXT.timerStart(target.timerSec) };
        case "timer_stop": return { input, output: USER_FSM_TRACE_TEXT.timerStop };
        case "timer_pause": return { input: "자리 안 보임", output: timerRemaining("타이머 일시 정지", target.timerSec) };
        case "timer_resume": return { input: "자리 관찰 재개", output: timerRemaining("타이머 재개", target.timerSec) };
        case "timer_defer": return { input: "시청 확인 대기", output: "타이머 만료 보류" };
        case "timer_end": return { input, output: triggerText(TIMEOUT) };
      }
    }
    // 가전 상태 변화: 바뀐 상태 글, 사람이 리모컨으로 바꾼 것은 고정 출력(사용자가 끔·켬)
    if (event === "device" && target?.device) {
      return { input: kindEntry(target.device)?.label, ...(target.deviceState ? { output: deviceText(target.device, target.deviceState).label } : {}) };
    }
    if (event === "device_tool" || event === "tv_off_run" || event === "remote_sent" || event === "remote_pressed" || target?.step === "device") {
      const device = kindEntry(target?.device)?.label;
      const command = target?.deviceCommand ? deviceCommandText(target.deviceCommand) : undefined;
      return { input: [device, command].filter(Boolean).join(" · ") || undefined };
    }
    if (target?.step === "ask") {
      const choices = target.choices?.map(choice => choiceLabels.get(choice)).filter(Boolean).join(" / ");
      const reason = target.phoneReason ? phoneReasonText[target.phoneReason] : undefined;
      return said ? { output: choices || said } : { input: [reason, choices].filter(Boolean).join(" · ") || "사용자 선택" };
    }
    if (target?.step === "say") return { input: target.phoneReason ? phoneReasonText[target.phoneReason] : "사용자 알림" };
    if (target?.step === "wait") return { input: target.timerSec === undefined ? "완료 조건" : `완료 조건 · 최대 ${target.timerSec}초` };
    // 시청 종료 · 사용자 이동: 저장된 구역·방 이름
    if (event === "watch_end") return target?.place ? { input: target.place } : {};
    if (event === "person_moved") return { ...(target?.place ? { input: target.place } : {}), ...(target?.placeTo ? { output: target.placeTo } : {}) };
    // 사용자 활동 변화: 짧은 활동 이름(식사 → TV 시청)
    if (event === "activity_changed") {
      const from = target?.personFrom ? ACTIVITY_SHORT[target.personFrom] : undefined, to = target?.personState ? ACTIVITY_SHORT[target.personState] : undefined;
      return { ...(from ? { input: from } : {}), ...(to ? { output: to } : {}) };
    }
    // 다음 활동 관찰의 첫 선택
    if (event === "wait" && target?.cupRule === "cup_after_next") return { input: TRACE_TEXT.cupRule.cup_after_next.input, output: TRACE_TEXT.cupRule.cup_after_next.output };
    if (event === "seat_empty") {
      return { input: target?.by === "yolo" ? TRACE_TEXT.seat.yolo : TRACE_TEXT.seat.photo,
        ...(target?.emptyMs !== undefined ? { output: TRACE_TEXT.seat.empty((target.emptyMs / 1000).toFixed(1)) } : {}) };
    }
    const objects = this.objects?.() ?? [];
    const object = objects.find(value => value.id === refs.object_id);
    const destination = target?.destination;
    const surfaces = this.surfaces?.() ?? [];
    const surface = destination ? surfaces.find(value => value.id === destination || (value.basin && value.id + "#basin" === destination)) : undefined;
    const place = surface?.label ?? (object?.surface ? surfaces.find(value => value.id === object.surface)?.label : undefined);
    const name = object ? OBJECT_NAME[object.cls] : undefined;
    const number = object && /^\w+_(\d+)$/.exec(object.id)?.[1];
    const input = [name && number ? `${name} ${number}` : name, place].filter(Boolean).join(" · ") || undefined;
    const task = taskOf(target?.action ?? null)?.name;
    const item = name ?? "물건";
    if (event === "action") {
      // 화살표가 고른 일: 입력은 그 화살표의 까닭 글(컵 습관 규칙이면 그 고정 글, 아니면 사용자가 정한 짧은 조건형), 배운 화살표면 출력에 표시한다
      const rule = target?.personFrom && target.action ? RULE_IF[target.action] : undefined;
      const cup = target?.cupRule === "cup_leave_clear" ? TRACE_TEXT.cupRule.cup_leave_clear.input
        : target?.cupRule === "cup_after_next" ? TRACE_TEXT.cupRule.cup_after_next.clear : undefined;
      const start = target?.action ? TRACE_TEXT.start[target.action] ?? task : task;
      return { input: cup ?? rule ?? input, output: start && target?.learned ? `${start} · ${TRACE_TEXT.learned}` : start };
    }
    if (event === "goal" || event === "activity_result") {
      const goal = [task, input].filter(Boolean).join(" · ") || undefined;
      const drop = event === "goal" && target?.goalDrop ? TRACE_TEXT.drop[target.goalDrop](item) : undefined;
      // 끝까지 한 활동은 그 행동의 끝 글(컵 정리 완료)
      const done = event === "activity_result" && said === TRACE_OUTPUT.activity_done && target?.action ? TRACE_TEXT.done[target.action] : undefined;
      const head = done ?? said;
      const first = event === "activity_result" && target?.firstCommandMs !== undefined && head
        ? `${head} · ${TRACE_TEXT.firstCommand((target.firstCommandMs / 1000).toFixed(1))}` : undefined;
      const out = drop ?? first ?? done;
      return { input: goal, ...(out ? { output: out } : {}) };
    }
    if (event === "check" && target?.checks?.length && said) {
      return { input, output: [...target.checks.map(check => TRACE_TEXT.check[check](item)), said].join(" · ") };
    }
    return { input };
  }
}

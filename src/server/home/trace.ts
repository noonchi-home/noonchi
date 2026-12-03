import { TRACE_TEXT } from "../../act/labels.js";
import { taskOf } from "../../act/tasks.js";
import type { AttemptKey, EvidenceRef } from "../../contract/assistance.js";
import type { AssistanceAttempt, AssistanceExecution } from "../../contract/assistance-outcome.js";
import type { DeviceState } from "../../contract/devices.js";
import type { RemoteEvent } from "../../contract/ir.js";
import type { PendingGoal } from "../../contract/goal.js";
import type { PlannedCommand } from "../../contract/phone.js";
import type { PlanStep, PlanView } from "../../contract/plan.js";
import type { TraceEvent, TraceOutput, TraceRefs, TraceState, TraceTarget } from "../../contract/trace.js";
import type { WorldChange, WorldView } from "../../contract/world.js";
import { kindEntry } from "../../devices/kinds.js";
import type { TvOfferNote } from "../../goal/index.js";
import type { TvHabitEvent } from "../../contract/tv-habit.js";
import { TRACE_OUTPUT, TraceJournal } from "../../record/index.js";
import { ACTIVITY_SHORT, FSM_STATE_TEXT, OBJECT_NAME, RULE_IF } from "../../world/labels.js";
import { cupRuleOf } from "../../brain/index.js";
import { becameKey, deviceText, type PlaneSurface } from "../../world/index.js";
import type { UserFsmJudgment } from "../../contract/userfsm.js";
import { ACTION_TASKS, APPLIANCE_TRIGGERS } from "../../brain/keyword/lists.js";
import { evidenceLine, evidenceText, triggerText, userStateText, USER_FSM_TRACE_TEXT } from "../../brain/userfsm/labels.js";

const goalPrep = { waiting: "goal_armed", planning: "goal_planning", ready: "goal_ready", failed: "failed" } satisfies Record<PendingGoal["prep"], TraceOutput>;
const goalState = { checking: "goal_checking", fired: "goal_fired", used: "goal_used", dropped: "goal_dropped" } as const;
const activityResult = { done: "activity_done", cancelled: "activity_cancelled", failed: "activity_failed" } satisfies Record<AssistanceExecution, TraceOutput>;
const attemptId = (key: AttemptKey) => JSON.stringify([key.boot, key.homeEpoch, key.attemptId]);
/** 크기를 묶은 기억: 오래된 것부터 버린다. */
function remember(map: Map<string, number>, key: string, value: number): void {
  map.set(key, value);
  if (map.size > 240) map.delete(map.keys().next().value!);
}

export class HomeTrace extends TraceJournal {
  private goalMark = "";
  /** 사용자 FSM이 마지막으로 받은 Trigger(무시한 것도). LLM 상태 맞춤(align)으로 옮긴 판단 줄의 입력이다. */
  private lastFsmTrigger: string | null = null;
  private readonly commands = new Map<string, { id: string; event: TraceEvent }>();
  private readonly settled = new Set<string>();
  private readonly deviceValues = new Map<string, Map<string, unknown>>();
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

  /** 사용자 FSM 판단 한 번(/userfsm/happened): FSM에 들어간 Trigger마다 「Trigger 인식」 줄(근거 → Trigger), 그 Trigger로 한 상태 이동·타이머·행동마다
   *  「사용자 FSM 판단」 줄(바로 앞 Trigger 이름 → 다음 상태·타이머·행동, 대시보드 오른쪽 열 시안 「사용자 FSM 판단 | 마시기 시작 | 음수 중」).
   *  같은 Trigger·같은 활동의 이동과 행동은 앞뒤 차례와 상관없이 한 줄이다(다음 상태 · 행동). LLM 상태 맞추기만 한 판단은 입력이 FSM이 마지막으로 받은 Trigger다.
   *  무시·넘김·모르는 상태는 이 줄이 아니다. */
  userFsm(j: UserFsmJudgment): void {
    const ALIGN = "align";
    let lastTrigger: string | null = null;
    let cause: { trigger: string } | Record<string, never> = {};
    const paired = (a: UserFsmJudgment["happened"][number] | undefined, b: UserFsmJudgment["happened"][number], kind: string) =>
      a?.kind === kind && a.trigger === b.trigger && a.t === b.t && a.activity === b.activity;
    j.happened.forEach((h, i) => {
      // 그 사건 때 상태: 뒤 사건의 첫 출발 상태(그때까지 바뀌지 않았다), 없으면 판단 뒤 상태
      const at = h.from ?? j.happened.slice(i + 1).find((x) => x.from !== undefined)?.from ?? j.state;
      const key = h.trigger + "@" + h.t;
      if (h.trigger !== ALIGN) this.lastFsmTrigger = h.trigger;
      if (h.trigger !== ALIGN && key !== lastTrigger) {
        lastTrigger = key;
        cause = { trigger: h.trigger };
        this.event("trigger", {}, "changed", undefined, { trigger: h.trigger, ...(h.trigger === j.trigger && j.evidence ? { triggerEvidence: j.evidence } : {}) });
      }
      const prev = j.happened[i - 1], next = j.happened[i + 1];
      // LLM 상태 맞춤(align)은 Trigger가 아니다: 입력은 맞추기 전 FSM이 마지막으로 받은 Trigger다(control 12-03, 02 앉음(소파) 뒤 대기 → TV 시청 중)
      const why = h.trigger === ALIGN && !("trigger" in cause) && this.lastFsmTrigger ? { trigger: this.lastFsmTrigger } : cause;
      if (h.kind === "move" || h.kind === "align") {
        const action = [next, prev].find((x) => paired(x, h, "action"))?.action;
        this.event("fsm_move", {}, "changed", undefined, { fsm: "move", personFrom: h.from ?? at, ...why, ...(h.to ? { personState: h.to } : {}), ...(action ? { action } : {}) });
      } else if (h.kind === "action" && !paired(prev, h, "move") && !paired(next, h, "move")) {
        this.event("fsm_move", {}, "changed", undefined, { fsm: "action", personFrom: at, ...why, ...(h.action ? { action: h.action } : {}) });
      } else if (h.kind === "timer_start") {
        // 활동마다 타이머가 있으면 그 활동 타이머의 끝, 아니면 가장 이른 끝(명세 2026-12-03)
        const end = (h.activity !== undefined ? j.timer_ends?.[h.activity] : undefined) ?? j.timer_end_ms;
        const sec = end !== undefined ? Math.round((end - h.t) / 1000) : undefined;
        this.event("fsm_move", {}, "changed", undefined, { fsm: "timer_start", personFrom: at, ...why, ...(sec !== undefined ? { timerSec: sec } : {}) });
      } else if (h.kind === "timer_stop") {
        this.event("fsm_move", {}, "changed", undefined, { fsm: "timer_stop", personFrom: at, ...why });
      }
    });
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
      const target = { observation: { kind: change.kind, subject: change.subject, state: change.state } };
      let row;
      if (change.kind === "person_gone" || change.kind === "person_room" || change.kind === "person_appeared" || change.kind === "person_state") {
        const output = change.kind === "person_gone" ? "person_not_seen" : change.kind === "person_appeared" ? "person_seen"
          : change.kind === "person_room" ? "person_room_changed" : "changed";
        row = this.event("person_changed", {}, output, undefined, target);
      } else if (["appeared", "gone", "state", "fixture"].includes(change.kind)) {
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
    const attrs = new Set([...(entry.profile.control?.attrs ?? []), ...entry.profile.sensors]);
    const prior = this.deviceValues.get(state.id) ?? new Map();
    this.deviceValues.set(state.id, prior);
    for (const attr of attrs) {
      const value = state.twin[attr];
      const key = becameKey(attr, value);
      if (!key) continue;
      if (!initial && prior.has(attr) && prior.get(attr) !== value) {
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

  /** TV 시청 종료(관찰 학습 중 TV ①): 「시청 종료 · <시청 구역> → 자리 떠남」, 다음 방이 하나로 정해지면 「사용자 이동 · <TV 방> → <그 방>」. 이름은 저장된 구역·방 이름. */
  tvHabit(e: TvHabitEvent, place: { zone: string | null; room: string | null; to: string | null }): void {
    const refs = { request_id: e.originId, object_id: e.device };
    this.terminal("watch_end", refs, "done", "viewer_left", e.atMs, e.atMs, undefined, place.zone ? { place: place.zone } : undefined);
    if (place.room && place.to) this.terminal("person_moved", refs, "done", "person_room_changed", e.atMs, e.atMs, undefined, { place: place.room, placeTo: place.to });
  }

  /** 리모컨 사건: 허브가 쏜 단추(TOOL 리모컨 신호)·사람이 누른 등록 단추(OBSERVATION 리모컨 누름). 단추 이름(사용자 글)은 싣지 않는다. */
  remote(e: RemoteEvent, kind: string | undefined) {
    const target = kind ? { device: kind } : undefined;
    if (e.kind === "sent") return this.event("remote_sent", { object_id: e.device }, "remote_signal_sent", undefined, target);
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

  command(cmd: PlannedCommand, step: PlanStep): void {
    if (!cmd.kind || step.status !== "active") return;
    const key = JSON.stringify([cmd.id, cmd.step]);
    if (this.commands.has(key) || this.settled.has(key)) return;
    const event = cmd.kind === "go" ? "move" : cmd.kind === "pick" ? "pick" : cmd.kind === "place" ? "place" : "work";
    const destination = cmd.target?.id ?? step.target?.objectId;
    const context = this.context({ plan_id: cmd.id });
    if (event === "pick" && destination) this.rememberContext(cmd.id, { ...context, object_id: destination });
    const object_id = event === "pick" ? destination : context?.object_id;
    const id = this.start(event, { plan_id: cmd.id, step_id: cmd.step, ...(object_id ? { object_id } : {}) }, step.started_ms, { destination });
    if (step.started_ms !== undefined && !this.firstCommands.has(cmd.id)) remember(this.firstCommands, cmd.id, step.started_ms);
    this.commands.set(key, { id, event });
    if (this.commands.size > 240) this.commands.delete(this.commands.keys().next().value!);
  }

  plan(plan: PlanView): void {
    for (const step of plan.steps) {
      if (step.status === "pending" || step.status === "active") continue;
      const key = JSON.stringify([plan.id, step.id]);
      const current = this.commands.get(key);
      if (!current) continue;
      this.commands.delete(key);
      this.settled.add(key);
      if (this.settled.size > 240) this.settled.delete(this.settled.values().next().value!);
      const state = step.status === "skipped" ? "cancelled" : step.status;
      const output = state === "failed" ? "failed" : state === "cancelled" ? "stopped"
        : current.event === "place" ? "place_done" : current.event === "move" ? "move_done" : "step_done";
      this.finish(current.id, state, output, step.ended_ms);
    }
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
    // 사용자 FSM: Trigger 인식(근거 → Trigger 이름), 사용자 FSM 판단(바로 앞 Trigger 이름, 없으면 그때 상태 → 다음 상태·타이머·행동)
    if (event === "trigger" && target?.trigger) {
      const evidence = evidenceText(target.triggerEvidence);
      const t = target.trigger;
      const input = evidence ? evidenceLine(evidence) : (APPLIANCE_TRIGGERS as readonly string[]).includes(t) ? USER_FSM_TRACE_TEXT.appliance
        : t === "Timeout" ? USER_FSM_TRACE_TEXT.timer : undefined;
      return { ...(input ? { input } : {}), output: triggerText(t) };
    }
    if (event === "fsm_move" && target?.fsm) {
      // 사용자 FSM 판단 줄 OUTPUT은 새 상태만(확정 시안 「음수 중」, control 12-03): 행동은 계획 준비·TOOL 줄과 현재 판단 카드가 보인다.
      // 행동만 낸 판단은 상태가 그대로라 그 상태다. 타이머 시작·멈춤은 그 글이다
      const output = target.fsm === "timer_start" ? (target.timerSec !== undefined ? USER_FSM_TRACE_TEXT.timerStart(target.timerSec) : USER_FSM_TRACE_TEXT.timer)
        : target.fsm === "timer_stop" ? USER_FSM_TRACE_TEXT.timerStop
        : target.fsm === "action" ? (target.personFrom ? userStateText(target.personFrom) : undefined)
        : target.personState ? userStateText(target.personState) : undefined;
      const input = target.trigger ? triggerText(target.trigger) : target.personFrom ? userStateText(target.personFrom) : undefined;
      return { ...(input ? { input } : {}), ...(output ? { output } : {}) };
    }
    // 가전 상태 변화: 바뀐 상태 글, 사람이 리모컨으로 바꾼 것은 고정 출력(사용자가 끔·켬)
    if (event === "device" && target?.device) {
      return { input: kindEntry(target.device)?.label, ...(target.deviceState ? { output: deviceText(target.device, target.deviceState).label } : {}) };
    }
    if (event === "device_tool" || event === "tv_off_run" || event === "remote_sent" || event === "remote_pressed") return { input: kindEntry(target?.device)?.label };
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

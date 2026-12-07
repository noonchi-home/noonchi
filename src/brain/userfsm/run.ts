// 사용자 FSM을 움직이는 코드(3단계). 트리거를 받아 상태를 옮기고, 로봇이 할 행동과 기록을 내놓는다. LLM은 부르지 않는다.
// 시간은 트리거에 붙은 사진 시각(밀리초)으로 잰다. 「지금」은 카메라 결과(「없음」 포함)의 시각이다.
// 가전 트리거는 카메라 시각이 그 시각을 지날 때까지 기다렸다가 시각 순서로 처리한다.
// 활동 여럿을 함께 켜 둔다(specs/2026-12-03-userfsm-multi-activity.md): 켜진(~ ongoing) 활동마다 상태 하나를 들고, 「~ done」에 들어가면 그 활동은 빠진다.
// 신호는 출발 상태들(켜진 활동들의 상태 + 마지막으로 들어간 상태 `state`)의 화살표를 모두 탄다. 도착 활동이 같은 화살표가 둘이면 먼저 나온 하나만 탄다.
// 화살표는 도착 상태의 활동만 바꾼다. 앞 활동은 그 활동의 「~ done」으로 갈 때만 끝난다(명세 3·4).
// LLM은 2초마다 「지금 상태 + 트리거」를 말한다(둘 다 쓴다). 먼저 트리거로 화살표를 탄다(없으면 무시하고 기록).
// 그다음 LLM이 두 번 연속 같은 상태를 말했는데 그 활동의 지금 상태와 다르면: 그 활동 자기 상태(꺼진 활동이면 `state`)에서
// 「→ 그 상태」 화살표가 있으면 맞추지 않고 그 화살표의 Trigger를 기다린다(대본 C-2 마시기 시작으로 음수 중).
// 화살표가 없으면 행동 없이 옮기고 기록한다(밤 자기반성 재료, 02: 대기 → TV 시청 중). FSM에 없는 상태면 무시하고 기록한다.
// 대기(처음 상태)의 화살표: FSM이 「<활동> ongoing」으로 들어가는 화살표에 그 활동의 시작 Trigger(「<활동> started」, 예: drinking started)를 쓰면
// 대기에서도 그 Trigger로 그 상태에 들어간다. 대기는 아무 활동도 시작하지 않은 때라, 다른 Trigger(의자 앉음 · 컵 듦)는 대기에서 타지 않는다.
// 타이머는 활동마다 따로이고 켠 상태의 것이다. 켠 상태를 떠나면 멈춘다:
// 그 상태의 Stop_Timer 화살표, 켠 상태에서 다른 상태로 가는 화살표·LLM 상태 맞추기, 그 활동의 상태가 다른 상태로 바뀜 모두 같다.
// 켠 상태를 떠나지 않는 다른 활동의 화살표는 그 타이머를 건드리지 않는다(명세 5). 다 되면 켠 상태의 Timeout 화살표를 탄다.
// 화살표 조건(when): 그 Trigger들이 모두 지금 성립할 때만 탄다. 가전은 그 가전의 마지막 신호, 자리는 그 가구의 마지막 앉음 · 떠남이다.
// 조건이 안 된 화살표가 가는 상태는 LLM 상태 맞추기로도 가지 않는다(09: 소파에 앉았지만 TV가 안 켜졌으면 시청 중으로 맞추지 않고 타이머를 기다린다).
import type { SofaViewingObservation, TvVacancyObservation, TvViewingEvidence, UserFsmEvent } from "../../contract/userfsm.js";
import { TV_VACANCY_EMPTY, TV_VACANCY_INTERRUPTED } from "../../shared/userfsm.js";
import { SOFA_DEPARTURE, TV_OFF_ACTION, tvVacancyState } from "./tv-vacancy-policy.js";
import { DRINKING, SOFA_WATCH, SofaViewingGate, WATCHING_TV, isWatchCleanup, watchingSignal, type ApplianceTrigger } from "./sofa-viewing.js";
import { headWithin } from "../../shared/cut.js";
import type { Evidence } from "../keyword/triggers.js";
import { START_TIMER, STOP_TIMER, TIMEOUT, WATCHING_DONE, activityOf, isDoing, isDone, type Edge, type State, type UserFsm } from "./fsm.js";
import type { FsmTimerTrace } from "../../contract/userfsm.js";

/** 처음 상태. 맨 처음에만 있고 다시 돌아오지 않는다. 이름·답 낱말은 목록과 같은 영어다. */
export const IDLE = "idle";
/** 카메라 결과: 있던 자리가 보이는데 바뀐 게 없음. */
export const NOTHING = "none";
/** 카메라 결과: 있던 자리가 안 보임. 그동안 타이머를 멈춘다. */
export const SEAT_UNSEEN = "seat out of view";
/** LLM이 말한 상태로 맞출 때 기록에 쓰는 트리거 이름. */
export const ALIGN = "align";

/** Trigger 하나: 시각(카메라 Trigger는 그 변화가 난 시각, 가전 Trigger는 신호 시각, 없음은 사진 시각)과 이름, 그리고 근거(온톨로지 변화 또는 가전 신호 상태의 바뀜, src/brain/keyword/triggers.ts). */
export interface Trigger { t: number; trigger: string; evidence?: Evidence }
/** 카메라 결과: 트리거와, LLM이 말한 지금 상태(판단 못 하면 둘 다 비움). `state`는 말한 상태 하나(옛 뜻 그대로), `states`는 둘 이상(답 차례, 활동마다 하나). */
export interface CameraResult extends Trigger { state?: string; states?: readonly string[] }
/** 이번 답이 말한 상태들: `states`가 있으면 그것, 아니면 `state` 하나, 둘 다 없으면 빈 목록. */
export const saidStates = (x: Pick<CameraResult, "state" | "states">): readonly string[] => x.states ?? (x.state ? [x.state] : []);
export type Happened = UserFsmEvent;

/** 활동 하나의 타이머: 켠 상태와 그 상태의 Timeout 화살표, 남은 밀리초와, 세는 중이면 다시 세기 시작한 시각(멈췄으면 null). */
type Timer = { owner: string; edge: Edge | undefined; left: number; since: number | null; deferred?: true };
type RunnerInput = { kind: "device"; t: number; device: ApplianceTrigger }
  | { kind: "sofa"; t: number; photo: SofaViewingObservation }
  | { kind: "camera"; t: number; camera: CameraResult };

const DEVICE_WORDS = ["on", "off", "opened", "closed"];
/** 가전 트리거의 가전 이름(「tv on」 → 「tv」). 가전 트리거가 아니면 null. */
const deviceOf = (trigger: string): string | null => {
  const i = trigger.lastIndexOf(" ");
  return i > 0 && DEVICE_WORDS.includes(trigger.slice(i + 1)) ? headWithin(trigger, i) : null;
};
/** 자리 트리거의 가구와 앉음 여부(「sat down(sofa)」 → [sofa, true]). 자리 트리거가 아니면 null. */
const seatOf = (trigger: string): [string, boolean] | null => {
  const m = /^(sat down|left seat)\((.+)\)$/.exec(trigger);
  return m ? [m[2]!, m[1] === "sat down"] : null;
};
/** 활동의 시작 Trigger 이름(src/brain/keyword/triggers.ts 「drinking started」 · 「eating started」). */
const startOf = (activity: string) => `${activity} started`;
/** 대기의 화살표: 「<활동> ongoing」으로 들어가는 FSM 화살표가 그 활동의 시작 Trigger를 쓰면 그 Trigger 하나로 그 상태에 간다. */
const idleArrows = (fsm: UserFsm): Edge[] =>
  fsm.states.filter((s) => isDoing(s.id)).flatMap((s) => {
    const start = startOf(activityOf(s.id));
    return fsm.states.some((x) => x.next.some((e) => e.to === s.id && e.on.includes(start))) ? [{ on: [start], to: s.id }] : [];
  });

/** 그 가전의 마지막 트리거가 이것이면 이미 된 행동(공통 규칙 2). */
const ALREADY: Record<string, string> = { "turn on tv": "tv on", "turn off tv": "tv off" };

export class UserFsmRunner {
  /** 마지막으로 들어간 상태(처음 idle). 다른 활동이 켜져 있어도 이 상태의 화살표는 산다(명세 「빈칸 하나」). */
  state = IDLE;
  /** 켜진(~ ongoing) 활동 → 그 활동의 상태, 넣은 차례. 「~ done」에 들어가면 빠지고, 다시 「~ ongoing」이면 맨 뒤로 들어간다. */
  readonly activities = new Map<string, string>();
  /** 활동 → 그 활동의 타이머, 넣은 차례(명세 5). */
  private timers = new Map<string, Timer>();
  private vacancy: { end: number; device: string } | undefined;
  private waiting: RunnerInput[] = [];
  private readonly viewing = new SofaViewingGate();
  private readonly watchEdge: Edge | undefined;
  private drinkStarted = -Infinity;
  private watchCleanupDone = false;
  private advancedThrough = -Infinity;
  private devices = new Map<string, string>();
  /** 가구마다 마지막 자리 트리거가 앉음이었는가. */
  private seats = new Map<string, boolean>();
  /** 바로 앞 카메라 결과에서 LLM이 말한 활동 → 상태. 판단마다 통째로 바꾼다(말하지 않은 활동은 이어지지 않는다). */
  private lastSaid = new Map<string, string>();
  private readonly idle: Edge[];

  constructor(private readonly fsm: UserFsm) {
    this.idle = idleArrows(fsm);
    this.watchEdge = this.stateOf(DRINKING)?.next.find(isWatchCleanup);
  }

  /** 가전 트리거. 카메라 시각이 이 시각을 지날 때까지 기다린다. */
  appliance(x: ApplianceTrigger): void {
    this.waiting.push({ kind: "device", t: x.t, device: x });
  }

  observeSofa(photo: SofaViewingObservation): void {
    this.waiting.push({ kind: "sofa", t: photo.t, photo });
  }

  /** 카메라 결과(2초마다, 「없음」·「자리 안 보임」 포함). 이 시각까지 일어난 일을 시각 순서로 처리한 뒤 LLM 상태로 맞춘다. */
  camera(x: CameraResult, observed = x.t, timers?: FsmTimerTrace[]): Happened[] {
    const out = this.advance(observed, x, timers);
    this.align(x, out);
    return out;
  }

  /** 시각만 지남(카메라 결과 없이, 타이머 끝 알람): t까지 온 가전 트리거를 시각 순서로 처리하고 t까지 끝난 타이머의 Timeout을 처리한다.
   *  t 뒤 가전 트리거는 카메라 시각을 기다린다(실제 U1203t 09-1: 40.6초 TV 켜짐을 두고 41.6초 Timeout이 먼저 컵을 치웠다). */
  clock(t: number, timers?: FsmTimerTrace[]): Happened[] {
    return this.advance(t, undefined, timers);
  }

  private advance(t: number, camera?: CameraResult, timers?: FsmTimerTrace[]): Happened[] {
    const out: Happened[] = [];
    const due = this.waiting.filter(w => w.t <= t);
    this.waiting = this.waiting.filter(w => w.t > t);
    if (camera) due.push({ kind: "camera", t: camera.t, camera });
    due.sort((a, b) => a.t - b.t);
    let i = 0;
    let lateEvidence = false;
    while (i < due.length) {
      const at = due[i]!.t;
      this.timeout(at, out, timers, false);
      let checkViewing = false;
      const start = i;
      while (i < due.length && due[i]!.t === at) {
        const input = due[i++]!;
        if (input.kind === "device" && input.device.deviceId) {
          this.viewing.device(input.device);
          if (input.device.trigger === "tv on") checkViewing = true;
        } else if (input.kind === "sofa") {
          this.viewing.photo(input.photo);
          checkViewing ||= input.photo.observation.kind === "watching";
        } else if (input.kind === "camera") {
          const seat = seatOf(input.camera.trigger);
          if (seat && (seat[0] === "sofa" ? !seat[1] : seat[1])) this.viewing.left(at);
        }
      }
      const batch = due.slice(start, i);
      for (const input of batch) {
        if (input.kind === "device" && input.device.deviceId) this.handleDevice(input.device, out, timers);
      }
      if (at < this.advancedThrough) lateEvidence ||= checkViewing;
      else {
        if (checkViewing) this.confirmViewing(at, out);
        this.releaseDeferredDrink(at);
      }
      this.timeout(at, out, timers);
      for (const input of batch) {
        if (input.kind === "device" && !input.device.deviceId) this.handleDevice(input.device, out, timers);
        if (input.kind === "camera") {
          const x = input.camera;
          if (x.trigger === SEAT_UNSEEN) this.pause(at, out.length, timers);
          else this.resume(at, out.length, timers);
          if (x.trigger !== NOTHING && x.trigger !== SEAT_UNSEEN) this.handle(x, out, timers);
        }
      }
    }
    this.advancedThrough = Math.max(this.advancedThrough, t);
    if (lateEvidence) this.confirmViewing(this.advancedThrough, out);
    this.releaseDeferredDrink(this.advancedThrough);
    this.timeout(this.advancedThrough, out, timers);
    return out;
  }

  private releaseDeferredDrink(t: number): void {
    const drink = this.timers.get("drinking");
    if (!drink?.deferred || this.viewing.awaitingViewing(this.drinkStarted) || (drink.edge && isWatchCleanup(drink.edge))) return;
    delete drink.deferred;
    drink.since = t;
    drink.left = 0;
  }

  private handleDevice(x: ApplianceTrigger, out: Happened[], timers?: FsmTimerTrace[]): void {
    if (x.initial) {
      const device = deviceOf(x.trigger);
      if (device) this.devices.set(device, x.trigger);
    } else {
      const first = out.length;
      this.handle(x, out, timers);
      if (x.trigger === "tv off" && x.deviceId) {
        for (let i = first; i < out.length; i++) out[i]!.device_id = x.deviceId;
      }
    }
  }

  private confirmViewing(t: number, out: Happened[]): void {
    if (!this.watchEdge || this.watchCleanupDone || !this.fromStates().includes(DRINKING)) return;
    const evidence = this.viewing.evidence(t, this.drinkStarted);
    if (!evidence || !this.met(this.watchEdge, true)) return;
    this.watchCleanupDone = true;
    this.take(this.watchEdge, { t, trigger: SOFA_WATCH }, out, DRINKING, evidence);
  }

  tvVacancy(observation: TvVacancyObservation, timers?: FsmTimerTrace[]): Happened[] {
    const state = tvVacancyState(this.fsm);
    if (state?.timerSec === undefined) return [];
    const { kind, t, device_id } = observation;
    const activity = activityOf(state.id);
    const trigger = kind === "start" ? TV_VACANCY_EMPTY : kind === "stop" ? TV_VACANCY_INTERRUPTED : TIMEOUT;
    const action = kind === "start" ? START_TIMER : kind === "stop" ? STOP_TIMER : TV_OFF_ACTION;
    if (!state.next.some(edge => edge.to === state.id && edge.action === action && edge.on.includes(trigger))) return [];
    const frame_id = kind === "stop" ? undefined : observation.frame_id;
    const event = { t, trigger, activity, device_id, ...(frame_id ? { frame_id } : {}) };
    if (kind === "start") {
      if (this.vacancy) return [];
      const remainingMs = state.timerSec * 1000;
      this.vacancy = { end: t + remainingMs, device: device_id };
      timers?.push({ ...event, kind: "timer_start", before: 0, remainingMs });
      return [{ ...event, kind: "timer_start" }];
    }
    if (this.vacancy?.device !== device_id || (kind === "expire" && t < this.vacancy.end)) return [];
    this.vacancy = undefined;
    if (kind === "stop") return [{ ...event, kind: "timer_stop" }];
    timers?.push({ ...event, kind: "timer_end", before: 0, remainingMs: 0 });
    return [{ ...event, kind: "action", action }];
  }

  /** 신호를 찾는 출발 상태: 켜진 활동들의 상태(넣은 차례) + 마지막으로 들어간 상태(맨 뒤), 겹치면 한 번. */
  fromStates(): string[] {
    return [...new Set([...this.activities.values(), this.state])];
  }

  /** LLM이 활동마다 두 번 연속 같은 상태를 말했으면 그 활동을 그 상태로 맞춘다(명세 7). */
  private align(x: CameraResult, out: Happened[]): void {
    const said = saidStates(x);
    const prev = this.lastSaid;
    this.lastSaid = new Map(said.map((s) => [activityOf(s), s]));
    for (const s of said) {
      const activity = activityOf(s);
      if (s === WATCHING_TV && tvVacancyState(this.fsm) && out.some(h => h.trigger === SOFA_DEPARTURE && h.to === WATCHING_DONE)) {
        this.lastSaid.delete(activity);
      } else if (prev.get(activity) === s) this.alignOne(s, x.t, out);
    }
  }

  /** 말한 상태의 활동이 지금 그 상태가 아니면 맞춘다. 켜진 활동이면 그 활동 자기 상태에서, 꺼진 활동이면 마지막으로 들어간 상태에서 화살표를 찾는다(명세 7). */
  private alignOne(said: string, t: number, out: Happened[]): void {
    const a = activityOf(said);
    const cur = this.activityState(a);
    if (said === cur) return;
    if (a === activityOf(WATCHING_TV) && this.watchEdge
      && this.fromStates().includes(DRINKING) && !this.watchCleanupDone) return;
    const from = cur ?? this.state;
    const before = this.activities.size;
    if (!this.stateOf(said)) {
      this.put(out, [[{ t, kind: "unknown_state", trigger: ALIGN, from, to: said }, a]], before);
      return;
    }
    // 꺼진 활동의 「~ done」인데 마지막 상태도 이미 done이면 끝낼 것이 없어 맞추지 않는다( 최종 검토: 컵을 싱크대에 두고 TV를 끈 뒤
    // 낮 AI가 「watching_tv done」·「drinking done」을 계속 말하면 판단마다 `state`가 두 done 사이를 오가며 맞추기 기록 둘을 남겼다).
    if (cur === undefined && isDone(said) && isDone(this.state)) return;
    // 「시간 다 됨」 화살표는 「기다렸다가」 돕는 화살표라 상태 맞추기로 타지 않는다( 실험: 낮 AI가 「음수 끝」을 두 번 말하자
    // 「시간 다 됨 / 컵 치우기」를 기다림 없이 해서 사람이 직접 치우려던 컵을 치움). 출발 상태 활동의 타이머가 돌고 있고 그 화살표가 가는 상태를
    // 말했으면 맞추지 않고 타이머를 기다린다.
    const next = this.arrowsOf(from);
    if (this.timers.has(activityOf(from)) && next.some((e) => e.on.includes(TIMEOUT) && e.to === said)) return;
    // 「→ 그 상태」 화살표가 있으면 그 Trigger를 기다린다(조건이 안 된 화살표도 같다: 09 소파에 앉았지만 TV가 안 켜졌으면 타이머를 기다린다)
    if (next.some((e) => e.to === said && !e.on.includes(TIMEOUT))) return;
    const got: [Happened, string][] = [];
    this.leave(t, ALIGN, from, said, got);
    got.push([{ t, kind: "align", trigger: ALIGN, from, to: said }, a]);
    this.enter(said, t);
    this.put(out, got, before);
  }

  /** 세는 중인 타이머들 중 가장 이른 끝 시각(ms). 타이머가 없거나 다 멈췄으면 null. */
  timerEnd(): number | null {
    const ends = Object.values(this.timerEnds());
    return ends.length ? Math.min(...ends) : null;
  }

  timerAlarmEnd(): number | null {
    const ends = [...this.timers.values()].flatMap(tm => tm.since === null || tm.deferred ? [] : [tm.since + tm.left]);
    return ends.length ? Math.min(...ends) : null;
  }

  /** 세는 중인 타이머의 활동 → 끝 시각(ms). */
  timerEnds(): Record<string, number> {
    const ends: Record<string, number> = {};
    for (const [a, tm] of this.timers) if (tm.since !== null) ends[a] = tm.since + tm.left;
    if (this.vacancy) ends.watching_tv = this.vacancy.end;
    return ends;
  }

  private stateOf(id: string): State | undefined {
    return this.fsm.states.find((s) => s.id === id);
  }

  /** 활동의 지금 상태: 켜져 있으면 그 상태, 아니면 마지막으로 들어간 상태가 그 활동의 것일 때 그 상태. */
  private activityState(a: string): string | undefined {
    return this.activities.get(a) ?? (activityOf(this.state) === a ? this.state : undefined);
  }

  /** 그 상태의 화살표(대기면 대기의 화살표). */
  private arrowsOf(id: string): Edge[] {
    return id === IDLE ? this.idle : this.stateOf(id)?.next ?? [];
  }

  private pause(t: number, before: number, timers?: FsmTimerTrace[]): void {
    for (const [activity, tm] of this.timers) if (tm.since !== null && !tm.deferred) {
      tm.left -= t - tm.since;
      tm.since = null;
      timers?.push({ kind: "timer_pause", before, t, activity, remainingMs: tm.left });
    }
  }

  private resume(t: number, before: number, timers?: FsmTimerTrace[]): void {
    for (const [activity, tm] of this.timers) if (tm.since === null) {
      tm.since = t;
      timers?.push({ kind: "timer_resume", before, t, activity, remainingMs: tm.left });
    }
  }

  /** t까지 끝난 타이머마다(이른 것부터, 같으면 넣은 차례) 끝난 시각에 켠 상태의 Timeout 화살표를 탄다. */
  private timeout(t: number, out: Happened[], timers?: FsmTimerTrace[], inclusive = true): void {
    for (;;) {
      let first: [string, Timer, number] | null = null;
      for (const [a, tm] of this.timers) {
        const end = tm.since === null || tm.deferred ? Infinity : tm.since + tm.left;
        if ((end < t || (inclusive && end === t)) && (!first || end < first[2])) first = [a, tm, end];
      }
      if (!first) return;
      const [a, timer, end] = first;
      const { owner, edge } = timer;
      const watchCleanup = owner === DRINKING && edge && isWatchCleanup(edge);
      if (edge?.action === "clear cup" && owner === DRINKING && this.watchEdge
        && (watchCleanup || this.viewing.awaitingViewing(this.drinkStarted))) {
        timer.deferred = true;
        timers?.push({ kind: "timer_defer", before: out.length, t: end, activity: a, remainingMs: 0 });
        out.push({ t: end, kind: "ignore", trigger: TIMEOUT, from: owner });
        continue;
      }
      this.timers.delete(a);
      timers?.push({ kind: "timer_end", before: out.length, t: end, activity: a, remainingMs: 0 });
      if (edge && !(owner === DRINKING && isWatchCleanup(edge))) this.take(edge, { t: end, trigger: TIMEOUT }, out, owner, undefined, timers);
    }
  }

  /** 화살표 조건이 모두 지금 성립하는가(조건이 없으면 그렇다). */
  private met(e: Edge, verifiedViewing = false): boolean {
    return (e.when ?? []).every((w) => {
      if (verifiedViewing && watchingSignal(w)) return true;
      const device = deviceOf(w);
      if (device) return this.devices.get(device) === w;
      const seat = seatOf(w);
      return !!seat && this.seats.get(seat[0]) === seat[1];
    });
  }

  private handle(x: Trigger, out: Happened[], timers?: FsmTimerTrace[]): void {
    if (x.trigger === TV_VACANCY_EMPTY || x.trigger === TV_VACANCY_INTERRUPTED) return;
    const device = deviceOf(x.trigger);
    if (device) this.devices.set(device, x.trigger);
    const seat = seatOf(x.trigger);
    if (seat) this.seats.set(seat[0], seat[1]);
    // 출발 상태마다 탈 첫 화살표를 모은다. 도착 활동이 같은 화살표는 먼저 나온 하나만(명세 「빈칸 하나」). 다 모은 뒤 탄다.
    const picked: [Edge, string][] = [];
    for (const f of this.fromStates()) {
      const edge = this.arrowsOf(f).find((e) => e.on.includes(x.trigger) && this.met(e)
        && !(f === DRINKING && (isWatchCleanup(e) || (this.watchEdge && e.action === STOP_TIMER && watchingSignal(x.trigger)))));
      if (edge && !picked.some(([e]) => activityOf(e.to) === activityOf(edge.to))) picked.push([edge, f]);
    }
    for (const [edge, f] of picked) this.take(edge, x, out, f, undefined, timers);
    if (!picked.length) out.push({ t: x.t, kind: "ignore", trigger: x.trigger, from: this.state });
  }

  /** from 상태에서 화살표를 탄다. 타이머는 도착 상태의 활동 것이다. */
  private take(edge: Edge, x: Trigger, out: Happened[], from: string, viewing?: TvViewingEvidence, timers?: FsmTimerTrace[]): void {
    const a = activityOf(edge.to);
    const before = this.activities.size;
    const got: [Happened, string][] = [];
    if (edge.action === START_TIMER) {
      if (from === DRINKING && this.watchCleanupDone) return;
      const state = this.stateOf(from);
      if (this.timers.has(a)) got.push([{ t: x.t, kind: "skip", trigger: x.trigger, action: START_TIMER }, a]);
      // 0초 타이머는 켜지 않는다: Timeout 화살표가 다시 켜도 timeout()이 끝나게
      else if (state?.timerSec !== undefined && state.timerSec > 0) {
        this.timers.set(a, { owner: from, edge: state.next.find((e) => e.on.includes(TIMEOUT)), left: state.timerSec * 1000, since: x.t });
        timers?.push({ kind: "timer_start", before: out.length, t: x.t, trigger: x.trigger, activity: a, remainingMs: state.timerSec * 1000 });
        got.push([{ t: x.t, kind: "timer_start", trigger: x.trigger }, a]);
      }
    } else if (edge.action === STOP_TIMER) {
      if (!this.timers.has(a)) got.push([{ t: x.t, kind: "skip", trigger: x.trigger, action: STOP_TIMER }, a]);
      else {
        this.timers.delete(a);
        got.push([{ t: x.t, kind: "timer_stop", trigger: x.trigger }, a]);
      }
    } else {
      if (viewing) {
        if (this.timers.delete("drinking")) got.push([{ t: x.t, kind: "timer_stop", trigger: x.trigger }, "drinking"]);
        this.leave(x.t, x.trigger, from, edge.to, got);
      }
      const done = this.act(edge, x);
      if (done) got.push([done, a]);
    }
    if (edge.to !== from) {
      if (!viewing) this.leave(x.t, x.trigger, from, edge.to, got);
      got.push([{ t: x.t, kind: "move", trigger: x.trigger, from, to: edge.to }, a]);
      this.enter(edge.to, x.t);
    }
    this.put(out, viewing ? got.map(([h, activity]) => [{ ...h, viewing }, activity]) : got, before);
  }

  /** 화살표의 로봇 행동(없으면 undefined). */
  private act(edge: Edge, x: Trigger): Happened | undefined {
    if (edge.action === undefined || edge.action === START_TIMER || edge.action === STOP_TIMER) return undefined;
    const done = ALREADY[edge.action];
    const device = done ? deviceOf(done) : null;
    return { t: x.t, kind: device && this.devices.get(device) === done ? "skip" : "action", trigger: x.trigger, action: edge.action };
  }

  /** 일들(일, 그 활동)을 out에 넣는다. 그 일들 앞(before)이나 뒤에 켜진 활동이 둘 이상이면 활동을 싣는다(Ruling 6). */
  private put(out: Happened[], got: readonly [Happened, string][], before: number): void {
    const many = Math.max(before, this.activities.size) >= 2;
    for (const [h, activity] of got) out.push(many ? { ...h, activity } : h);
  }

  /** from에서 to로 가기 전: 켠 상태를 떠나는 타이머는 멈춘다(7절). 떠남은 켠 상태에서 다른 상태로 감,
   *  또는 그 활동의 상태가 켠 상태 아닌 상태로 바뀜이다. 켠 상태를 떠나지 않은 다른 활동의 타이머는 그대로 돈다(명세 5). Timeout 화살표로 가는 때는 이미 지웠다. */
  private leave(t: number, trigger: string, from: string, to: string, got: [Happened, string][]): void {
    if (to === from) return;
    for (const [a, tm] of this.timers) {
      if (tm.owner !== from && (a !== activityOf(to) || tm.owner === to)) continue;
      this.timers.delete(a);
      got.push([{ t, kind: "timer_stop", trigger }, a]);
    }
  }

  /** 상태를 옮긴다. 「~ ongoing」이면 그 활동을 켜고, 아니면 끈다. */
  private enter(to: string, t: number): void {
    if (to === DRINKING && this.activityState("drinking") !== DRINKING) {
      this.drinkStarted = t;
      this.watchCleanupDone = false;
    }
    this.state = to;
    if (isDoing(to)) this.activities.set(activityOf(to), to);
    else this.activities.delete(activityOf(to));
  }
}

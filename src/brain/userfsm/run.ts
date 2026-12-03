// 사용자 FSM을 움직이는 코드(3단계). 트리거를 받아 상태를 옮기고, 로봇이 할 행동과 기록을 내놓는다. LLM은 부르지 않는다.
// 시간은 트리거에 붙은 사진 시각(밀리초)으로 잰다. 「지금」은 카메라 결과(「없음」 포함)의 시각이다.
// 가전 트리거는 카메라 시각이 그 시각을 지날 때까지 기다렸다가 시각 순서로 처리한다.
// LLM은 2초마다 「지금 상태 + 트리거」를 말한다(2026-11-30 사용자 결정: 둘 다 쓴다).
// 먼저 트리거로 지금 상태의 화살표를 탄다(없으면 무시하고 기록). 그다음 LLM이 두 번 연속 같은 상태를 말했는데 지금 상태와 다르면:
// 「지금 → 그 상태」 화살표가 있으면 맞추지 않고 그 화살표의 Trigger를 기다린다(control 12-03, 04: 대본 C-2 마시기 시작으로 음수 중).
// 화살표가 없으면 행동 없이 옮기고 기록한다(밤 자기반성 재료, 02: 대기 → TV 시청 중). FSM에 없는 상태면 무시하고 기록한다.
// 대기(처음 상태)의 화살표: FSM이 「<활동> ongoing」으로 들어가는 화살표에 그 활동의 시작 Trigger(「<활동> started」, 예: drinking started)를 쓰면
// 대기에서도 그 Trigger로 그 상태에 들어간다. 대기는 아무 활동도 시작하지 않은 때라, 다른 Trigger(의자 앉음 · 컵 듦)는 대기에서 타지 않는다.
// 타이머는 켠 상태를 떠나면 멈춘다(plans/2026-12-03-demo-expectations.md 7절, 12-03 17:30 사용자 결정): 그 상태의 Stop_Timer 화살표,
// 다른 상태로 가는 화살표, LLM 상태 맞추기 모두 같다. 다 되면 그 상태의 Timeout 화살표를 탄다.
// 화살표 조건(when): 그 Trigger들이 모두 지금 성립할 때만 탄다. 가전은 그 가전의 마지막 신호, 자리는 그 가구의 마지막 앉음 · 떠남이다.
// 조건이 안 된 화살표가 가는 상태는 LLM 상태 맞추기로도 가지 않는다(09: 소파에 앉았지만 TV가 안 켜졌으면 시청 중으로 맞추지 않고 타이머를 기다린다).
import { headWithin } from "../../shared/cut.js";
import type { Evidence } from "../keyword/triggers.js";
import { activityOf, isDoing, START_TIMER, STOP_TIMER, TIMEOUT, type Edge, type State, type UserFsm } from "./fsm.js";

/** 처음 상태. 맨 처음에만 있고 다시 돌아오지 않는다. 이름·답 낱말은 목록과 같은 영어다(2026-12-02 사용자 결정). */
export const IDLE = "idle";
/** 카메라 결과: 있던 자리가 보이는데 바뀐 게 없음. */
export const NOTHING = "none";
/** 카메라 결과: 있던 자리가 안 보임. 그동안 타이머를 멈춘다. */
export const SEAT_UNSEEN = "seat out of view";
/** LLM이 말한 상태로 맞출 때 기록에 쓰는 트리거 이름. */
export const ALIGN = "align";

/** Trigger 하나: 시각(카메라 Trigger는 그 변화가 난 시각, 가전 Trigger는 신호 시각, 없음은 사진 시각)과 이름, 그리고 근거(온톨로지 변화 또는 가전 신호 상태의 바뀜, src/brain/keyword/triggers.ts). */
export interface Trigger { t: number; trigger: string; evidence?: Evidence }
/** 카메라 결과: 트리거와, LLM이 말한 지금 상태(판단 못 하면 비움). */
export interface CameraResult extends Trigger { state?: string }
export interface Happened {
  t: number;
  /** move 화살표로 이동, align 화살표 없이 LLM 상태로 이동, unknown_state LLM이 FSM에 없는 상태를 말함, ignore 무시,
   *  action 로봇 행동, skip 이미 되어 있어 넘어감, timer_start·timer_stop 타이머. */
  kind: "move" | "align" | "unknown_state" | "ignore" | "action" | "skip" | "timer_start" | "timer_stop";
  trigger: string;
  /** 그때 상태. */
  from?: string;
  to?: string;
  action?: string;
}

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
  state = IDLE;
  /** 켠 상태의 Timeout 화살표, 남은 밀리초와, 세는 중이면 다시 세기 시작한 시각(멈췄으면 null). */
  private timer: { edge: Edge | undefined; left: number; since: number | null } | null = null;
  private waiting: Trigger[] = [];
  private devices = new Map<string, string>();
  /** 가구마다 마지막 자리 트리거가 앉음이었는가. */
  private seats = new Map<string, boolean>();
  /** 바로 앞 카메라 결과에서 LLM이 말한 상태. */
  private lastSaid: string | null = null;
  private readonly idle: Edge[];

  constructor(private readonly fsm: UserFsm) {
    this.idle = idleArrows(fsm);
  }

  /** 가전 트리거. 카메라 시각이 이 시각을 지날 때까지 기다린다. */
  appliance(x: Trigger): void {
    this.waiting.push(x);
  }

  /** 카메라 결과(2초마다, 「없음」·「자리 안 보임」 포함). 이 시각까지 일어난 일을 시각 순서로 처리한 뒤 LLM 상태로 맞춘다. */
  camera(x: CameraResult): Happened[] {
    const out: Happened[] = [];
    const due = this.waiting.filter((w) => w.t <= x.t).sort((a, b) => a.t - b.t);
    this.waiting = this.waiting.filter((w) => w.t > x.t);
    for (const w of due) {
      this.timeout(w.t, out);
      this.handle(w, out);
    }
    this.timeout(x.t, out);
    if (x.trigger === SEAT_UNSEEN) this.pause(x.t);
    else this.resume(x.t);
    if (x.trigger !== NOTHING && x.trigger !== SEAT_UNSEEN) this.handle(x, out);
    this.align(x, out);
    return out;
  }

  /** 시각만 지남(카메라 결과 없이, 타이머 끝 알람): t까지 온 가전 트리거를 시각 순서로 처리하고 t까지 끝난 타이머의 Timeout을 처리한다.
   *  t 뒤 가전 트리거는 카메라 시각을 기다린다(실제 U1203t 09-1: 40.6초 TV 켜짐을 두고 41.6초 Timeout이 먼저 컵을 치웠다). */
  clock(t: number): Happened[] {
    const out: Happened[] = [];
    const due = this.waiting.filter((w) => w.t <= t).sort((a, b) => a.t - b.t);
    this.waiting = this.waiting.filter((w) => w.t > t);
    for (const w of due) {
      this.timeout(w.t, out);
      this.handle(w, out);
    }
    this.timeout(t, out);
    return out;
  }

  /** LLM이 두 번 연속 같은 상태를 말했고 지금 상태와 다르면 그 상태로 맞춘다. */
  private align(x: CameraResult, out: Happened[]): void {
    const said = x.state ?? null;
    const twice = said !== null && said === this.lastSaid;
    this.lastSaid = said;
    if (!twice || said === this.state) return;
    if (!this.fsm.states.some((s) => s.id === said)) {
      out.push({ t: x.t, kind: "unknown_state", trigger: ALIGN, from: this.state, to: said });
      return;
    }
    // 「시간 다 됨」 화살표는 「기다렸다가」 돕는 화살표라 상태 맞추기로 타지 않는다(2026-12-01 실험: 낮 AI가 「음수 끝」을 두 번 말하자
    // 「시간 다 됨 / 컵 치우기」를 기다림 없이 해서 사람이 직접 치우려던 컵을 치움). 타이머가 돌고 있고 그 화살표가 가는 상태를 말했으면
    // 맞추지 않고 타이머를 기다린다.
    const next = this.arrows();
    if (this.timer && next.some((e) => e.on.includes(TIMEOUT) && e.to === said)) return;
    // 「지금 → 그 상태」 화살표가 있으면 그 Trigger를 기다린다(조건이 안 된 화살표도 같다: 09 소파에 앉았지만 TV가 안 켜졌으면 타이머를 기다린다)
    if (next.some((e) => e.to === said && !e.on.includes(TIMEOUT))) return;
    this.leave(x.t, ALIGN, said, out);
    out.push({ t: x.t, kind: "align", trigger: ALIGN, from: this.state, to: said });
    this.state = said;
  }

  /** 세는 중인 타이머가 끝날 시각(ms). 타이머가 없거나 멈췄으면 null. */
  timerEnd(): number | null {
    return this.timer && this.timer.since !== null ? this.timer.since + this.timer.left : null;
  }

  private current(): State | undefined {
    return this.fsm.states.find((s) => s.id === this.state);
  }

  /** 지금 상태의 화살표(대기면 대기의 화살표). */
  private arrows(): Edge[] {
    return this.state === IDLE ? this.idle : this.current()?.next ?? [];
  }

  private pause(t: number): void {
    if (this.timer && this.timer.since !== null) this.timer = { ...this.timer, left: this.timer.left - (t - this.timer.since), since: null };
  }

  private resume(t: number): void {
    if (this.timer && this.timer.since === null) this.timer = { ...this.timer, since: t };
  }

  /** 타이머가 t까지 끝났으면 끝난 시각에 Timeout 화살표를 탄다. */
  private timeout(t: number, out: Happened[]): void {
    if (!this.timer || this.timer.since === null) return;
    const end = this.timer.since + this.timer.left;
    if (end > t) return;
    const { edge } = this.timer;
    this.timer = null;
    if (edge) this.take(edge, { t: end, trigger: TIMEOUT }, out);
  }

  /** 화살표 조건이 모두 지금 성립하는가(조건이 없으면 그렇다). */
  private met(e: Edge): boolean {
    return (e.when ?? []).every((w) => {
      const device = deviceOf(w);
      if (device) return this.devices.get(device) === w;
      const seat = seatOf(w);
      return !!seat && this.seats.get(seat[0]) === seat[1];
    });
  }

  private handle(x: Trigger, out: Happened[]): void {
    const device = deviceOf(x.trigger);
    if (device) this.devices.set(device, x.trigger);
    const seat = seatOf(x.trigger);
    if (seat) this.seats.set(seat[0], seat[1]);
    const edge = this.arrows().find((e) => e.on.includes(x.trigger) && this.met(e));
    if (edge) this.take(edge, x, out);
    else out.push({ t: x.t, kind: "ignore", trigger: x.trigger, from: this.state });
  }

  private take(edge: Edge, x: Trigger, out: Happened[]): void {
    const from = this.state;
    if (edge.action === START_TIMER) {
      const state = this.current();
      if (this.timer) out.push({ t: x.t, kind: "skip", trigger: x.trigger, action: START_TIMER });
      else if (state?.timerSec !== undefined) {
        this.timer = { edge: state.next.find((e) => e.on.includes(TIMEOUT)), left: state.timerSec * 1000, since: x.t };
        out.push({ t: x.t, kind: "timer_start", trigger: x.trigger });
      }
    } else if (edge.action === STOP_TIMER) {
      if (!this.timer) out.push({ t: x.t, kind: "skip", trigger: x.trigger, action: STOP_TIMER });
      else {
        this.timer = null;
        out.push({ t: x.t, kind: "timer_stop", trigger: x.trigger });
      }
    } else this.act(edge, x, out);
    if (edge.to !== from) {
      this.leave(x.t, x.trigger, edge.to, out);
      out.push({ t: x.t, kind: "move", trigger: x.trigger, from, to: edge.to });
      this.state = edge.to;
    }
  }

  /** 화살표의 로봇 행동. */
  private act(edge: Edge, x: Trigger, out: Happened[]): void {
    if (edge.action === undefined || edge.action === START_TIMER || edge.action === STOP_TIMER) return;
    const done = ALREADY[edge.action];
    const device = done ? deviceOf(done) : null;
    out.push({ t: x.t, kind: device && this.devices.get(device) === done ? "skip" : "action", trigger: x.trigger, action: edge.action });
  }

  /** 다른 상태로 가기 전: 돌던 타이머는 켠 상태의 것이라 멈춘다(7절). Timeout 화살표로 가는 때는 이미 지웠다. */
  private leave(t: number, trigger: string, to: string, out: Happened[]): void {
    if (!this.timer || to === this.state) return;
    this.timer = null;
    out.push({ t, kind: "timer_stop", trigger });
  }
}

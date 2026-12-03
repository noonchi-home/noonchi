// 사용자 FSM을 움직이는 코드(3단계). 트리거를 받아 상태를 옮기고, 로봇이 할 행동과 기록을 내놓는다. LLM은 부르지 않는다.
// 시간은 트리거에 붙은 사진 시각(밀리초)으로 잰다. 「지금」은 카메라 결과(「없음」 포함)의 시각이다.
// 가전 트리거는 카메라 시각이 그 시각을 지날 때까지 기다렸다가 시각 순서로 처리한다.
// LLM은 2초마다 「지금 상태 + 트리거」를 말한다(2026-11-30 사용자 결정: 둘 다 쓴다).
// 먼저 트리거로 지금 상태의 화살표를 탄다(없으면 무시하고 기록). 그다음 LLM이 두 번 연속 같은 상태를 말했는데 지금 상태와 다르면 그 상태로 맞춘다:
// 「지금 → 그 상태」 화살표가 있으면 그 행동도 하고, 없으면 행동 없이 옮기고 기록한다(밤 자기반성 재료). FSM에 없는 상태면 무시하고 기록한다.
// 타이머는 켠 상태의 것이다(plans/2026-12-03-demo-expectations.md 7절): 켠 상태와 그 상태의 Timeout 화살표를 들고, 상태가 바뀌어도 돈다.
// 다 되면 켠 상태의 Timeout 행동을 한다(지금 상태가 켠 상태면 그 화살표대로 옮기고, 아니면 행동만). 멈추는 것은 켠 상태의 Stop_Timer 화살표 트리거뿐이다.
import { headWithin } from "../../shared/cut.js";
import type { Evidence } from "../keyword/triggers.js";
import { START_TIMER, STOP_TIMER, TIMEOUT, type Edge, type State, type UserFsm } from "./fsm.js";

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
  /** 그때 상태. action은 다른 상태에서 켠 타이머의 행동일 때만 켠 상태를 싣는다. */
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
/** 그 가전의 마지막 트리거가 이것이면 이미 된 행동(공통 규칙 2). */
const ALREADY: Record<string, string> = { "turn on tv": "tv on", "turn off tv": "tv off" };

export class UserFsmRunner {
  state = IDLE;
  /** 켠 상태와 그 상태의 Timeout 화살표, 남은 밀리초와, 세는 중이면 다시 세기 시작한 시각(멈췄으면 null). */
  private timer: { owner: string; edge: Edge | undefined; left: number; since: number | null } | null = null;
  private waiting: Trigger[] = [];
  private devices = new Map<string, string>();
  /** 바로 앞 카메라 결과에서 LLM이 말한 상태. */
  private lastSaid: string | null = null;

  constructor(private readonly fsm: UserFsm) {}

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

  /** 시각만 지남(카메라 결과 없이, 타이머 끝 알람): t까지 끝난 타이머의 Timeout을 처리한다. 가전 트리거는 카메라 시각을 기다린다. */
  clock(t: number): Happened[] {
    const out: Happened[] = [];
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
    const next = this.current()?.next ?? [];
    if (this.timer && next.some((e) => e.on.includes(TIMEOUT) && e.to === said)) return;
    const edge = next.find((e) => e.to === said && !e.on.includes(TIMEOUT));
    if (edge) {
      this.take(edge, { t: x.t, trigger: ALIGN }, out);
      return;
    }
    out.push({ t: x.t, kind: "align", trigger: ALIGN, from: this.state, to: said });
    this.enter(said);
  }

  /** 세는 중인 타이머가 끝날 시각(ms). 타이머가 없거나 멈췄으면 null. */
  timerEnd(): number | null {
    return this.timer && this.timer.since !== null ? this.timer.since + this.timer.left : null;
  }

  private current(): State | undefined {
    return this.fsm.states.find((s) => s.id === this.state);
  }

  private pause(t: number): void {
    if (this.timer && this.timer.since !== null) this.timer = { ...this.timer, left: this.timer.left - (t - this.timer.since), since: null };
  }

  private resume(t: number): void {
    if (this.timer && this.timer.since === null) this.timer = { ...this.timer, since: t };
  }

  /** 타이머가 t까지 끝났으면 끝난 시각에 켠 상태의 Timeout을 처리한다. 지금 상태가 켠 상태가 아니면 행동만 하고(from: 켠 상태) 옮기지 않는다. */
  private timeout(t: number, out: Happened[]): void {
    if (!this.timer || this.timer.since === null) return;
    const end = this.timer.since + this.timer.left;
    if (end > t) return;
    const { owner, edge } = this.timer;
    this.timer = null;
    if (!edge) return;
    if (owner === this.state) this.take(edge, { t: end, trigger: TIMEOUT }, out);
    else this.act(edge, { t: end, trigger: TIMEOUT }, out, owner);
  }

  private handle(x: Trigger, out: Happened[]): void {
    const device = deviceOf(x.trigger);
    if (device) this.devices.set(device, x.trigger);
    // 다른 상태에서 켠 타이머: 켠 상태의 Stop_Timer 화살표 트리거면 멈춘다
    const owner = this.timer && this.timer.owner !== this.state ? this.fsm.states.find((st) => st.id === this.timer!.owner) : undefined;
    const stop = !!owner?.next.some((e) => e.action === STOP_TIMER && e.on.includes(x.trigger));
    if (stop) {
      this.timer = null;
      out.push({ t: x.t, kind: "timer_stop", trigger: x.trigger });
    }
    const edge = this.current()?.next.find((e) => e.on.includes(x.trigger));
    if (edge) this.take(edge, x, out);
    else if (!stop) out.push({ t: x.t, kind: "ignore", trigger: x.trigger, from: this.state });
  }

  private take(edge: Edge, x: Trigger, out: Happened[]): void {
    const from = this.state;
    if (edge.action === START_TIMER) {
      const state = this.current();
      if (this.timer) out.push({ t: x.t, kind: "skip", trigger: x.trigger, action: START_TIMER });
      else if (state?.timerSec !== undefined) {
        this.timer = { owner: from, edge: state.next.find((e) => e.on.includes(TIMEOUT)), left: state.timerSec * 1000, since: x.t };
        out.push({ t: x.t, kind: "timer_start", trigger: x.trigger });
      }
    } else if (edge.action === STOP_TIMER) {
      // 다른 상태에서 켠 타이머는 그 상태의 Stop_Timer로만 멈춘다(handle)
      if (!this.timer || this.timer.owner !== from) out.push({ t: x.t, kind: "skip", trigger: x.trigger, action: STOP_TIMER });
      else {
        this.timer = null;
        out.push({ t: x.t, kind: "timer_stop", trigger: x.trigger });
      }
    } else this.act(edge, x, out);
    if (edge.to !== from) {
      out.push({ t: x.t, kind: "move", trigger: x.trigger, from, to: edge.to });
      this.enter(edge.to);
    }
  }

  /** 화살표의 로봇 행동. owner: 다른 상태에서 켠 타이머의 행동이면 켠 상태. */
  private act(edge: Edge, x: Trigger, out: Happened[], owner?: string): void {
    if (edge.action === undefined || edge.action === START_TIMER || edge.action === STOP_TIMER) return;
    const done = ALREADY[edge.action];
    const device = done ? deviceOf(done) : null;
    out.push({ t: x.t, kind: device && this.devices.get(device) === done ? "skip" : "action", trigger: x.trigger, action: edge.action, ...(owner ? { from: owner } : {}) });
  }

  /** 상태를 옮긴다. 돌던 타이머는 켠 상태의 것이라 그대로 돈다(7절). */
  private enter(to: string): void {
    this.state = to;
  }
}

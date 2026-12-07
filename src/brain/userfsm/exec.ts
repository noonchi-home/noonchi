// 사용자 FSM 행동 → 실행(슬라이드 「FSM-Gated Proactive Decision Agent」 Execution Module).
// 판단 한 번(/userfsm/happened 몸, node.ts)의 행동은 그 행동의 로봇 일 판단 기록이 되어 기존 계획 모드·실행 추적으로 간다.
// 컵 치우기는 식탁에 남은 그 컵을 대상으로 하고, 컵 안 확인 없이 이동 → 집기 → 이동 → 놓기다(결정 4-5).
// 미리 계획: 컵 치우기 화살표가 있는 상태(음수 중)에 들어갈 때 그 컵의 계획을 만든다(그때 컵이 놓였던 면을 모르면 면에 놓인 것을 본 판단 때).
// 대상은 그 컵, 자리는 그 컵이 놓였던 식탁이다. 다음 컵 치우기 행동은 같은 회차라 그 계획을 쓴다. 다시 그 상태에 들어가면 새로 만든다.
// 실행 중 취소(같은 문서 5·6절): sat down(chair) 또는 (사람, 들고 있다, 치우던 그 컵) 시작이면 남은 단계를 취소하고 대기 자리로 간다.
// picked up cup은 그릇 무리(컵 · 병 · 캔)를 든 Trigger라 근거의 대상이 그 컵일 때만 취소한다(08: 54.8초 병1을 든 것은 취소가 아니다).
// 시연자가 든 컵은 (camera_holder, 들고 있다, 컵)이라 picked up cup이 아니다(src/brain/keyword/triggers.ts).
// 타이머를 켜면 폰 명령 줄에 대기 알림 한 줄을 낸다(같은 문서 8절).
import { createHash } from "node:crypto";
import type { FsmSelectionCause, SofaViewingObservation, TvViewingEvidence } from "../../contract/userfsm.js";
import type { DecisionRecord } from "../../contract/events.js";
import type { SofaViewing, WorldObject, WorldView } from "../../contract/world.js";
import { decisionWorld } from "../../world/index.js";
import { ACTION_TASKS } from "../keyword/lists.js";
import type { UserFsm } from "./fsm.js";
import { USER_FSM_PLAN_ROW } from "./labels.js";
import type { Happened } from "./run.js";

/** 미리 계획을 만드는 행동(대시보드 「계획 준비」 줄의 할 일, src/brain/userfsm/labels.ts USER_FSM_PLAN_ROW). */
const CLEAR_CUP = USER_FSM_PLAN_ROW.task;
const TV_OFF = "turn off tv";

/** 타이머를 켤 때 폰 명령 줄에 내는 대기 알림(사용자 초안 D-5 문구 바탕). */
export const WAIT_TEXT = "사용자가 다시 돌아올 수 있으니 잠시 대기해 주세요";

/** 판단 한 번(/userfsm/happened 몸에서 쓰는 칸, node.ts). evidence: 고른 Trigger의 근거(온톨로지 변화, 영어 키),
 *  said: LLM이 말한 지금 상태, said_states: 활동마다 말한 상태들(둘 이상일 때), state: 판단 뒤 사용자 FSM 상태(마지막으로 들어간 상태). */
export interface FsmJudgment { observed_ms: number; trigger: string; sofa_viewing?: SofaViewingObservation; evidence?: Readonly<Record<string, string>>; said?: string; said_states?: readonly string[]; happened: readonly Happened[]; state: string }
/** 실행 중 취소: sat_down 앉음(의자), picked_up (사람, 들고 있다, 그 컵) 시작. */
export type FsmCancel = { kind: "sat_down" } | { kind: "picked_up" };
/** 실행 중 취소 Trigger(이름은 src/brain/keyword/triggers.ts TRIGGER_DEFS). picked up cup은 근거의 대상이 치우던 그 컵일 때만이다. */
export const CANCEL_TRIGGERS: Readonly<Record<string, FsmCancel["kind"]>> = { "sat down(chair)": "sat_down", "picked up cup": "picked_up" };

export interface UserFsmActPorts {
  view(): WorldView;
  now(): number;
  /** 지금 쓰는 사용자 FSM과 그 판본 번호. */
  fsm(): UserFsm;
  version(): number;
  /** 판단 기록을 실행 쪽(계획 전 검사 → 계획 모드 → 실행 추적)으로 낸다. */
  submit(d: DecisionRecord, signal: FsmSelectionCause): void;
  /** 컵 치우기 계획을 미리 만든다(surface: 그 컵이 놓였던 식탁). */
  prepare(d: DecisionRecord, surface: string): void;
  /** 사용자 FSM이 낸 실행의 남은 단계를 멈춘다. */
  cancel(c: FsmCancel): void;
  /** 「turn off tv」: 기존 TV 끄기 길(/brain/tv_intent)로 보낸다. id: 이 행동의 판단 번호. */
  tvOff(id: string, signal: FsmSelectionCause, observedMs: number): void;
  /** 폰 명령 줄에 알림 한 줄(답 단추 없음). id: 그 사건의 번호. */
  notice(id: string, text: string): void;
}

const touched = (o: WorldObject) => (o.handling?.actor === "resident" ? o.handling.at_ms : Number.NEGATIVE_INFINITY);
/** 여럿이면 사람이 가장 최근에 다룬 컵, 그다음 가장 최근에 본 컵. */
const first = (cups: WorldObject[]) => [...cups].sort((a, b) => touched(b) - touched(a) || b.last_seen_ms - a.last_seen_ms)[0] ?? null;
/** 치울 컵: 식탁 등 면 위에 놓인 컵. */
const cupOnSurface = (world: WorldView) =>
  first(world.objects.filter((o) => o.cls === "cup" && o.status === "present" && !!o.surface && o.facts.place?.value === "on_table"));
/** 미리 계획의 컵: 놓였던 면이 있는 컵(마시는 중이면 사람 손에 있다). 지금 면이 없으면 마지막으로 놓였던 면(known)을 쓴다. 싱크대 안은 뺀다. */
const cupOfSurface = (world: WorldView, known: ReadonlyMap<string, PlacedSurface>) =>
  first(world.objects.filter((o) => o.cls === "cup" && o.status === "present" && (!!o.surface || known.has(o.id)) && o.facts.place?.value !== "in_sink"));

/** 컵이 마지막으로 놓였던 면(id · 이름). */
export interface PlacedSurface { surface: string; label: string | null }

function contradictsViewing(observation: SofaViewing, evidence: TvViewingEvidence): boolean {
  return observation.kind === "not_watching" || (observation.kind === "screen_off" && observation.device_id === evidence.device_id)
    || (observation.kind === "watching" && (observation.person_id !== evidence.person_id || observation.device_id !== evidence.device_id));
}

function viewingWithdrawn(j: FsmJudgment, evidence: TvViewingEvidence): boolean {
  const photo = j.sofa_viewing;
  return (!!photo && photo.t > evidence.watching_ms && contradictsViewing(photo.observation, evidence))
    || j.happened.some(h => h.t >= evidence.watching_ms && (h.trigger === "left seat(sofa)" || (h.trigger === "tv off" && h.device_id === evidence.device_id)));
}

export class UserFsmAct {
  /** 마지막으로 본 상태. */
  private at: string | null = null;
  /** 미리 만든 계획의 회차(「상태@들어간 때」). */
  private armed: string | null = null;
  /** 들어갈 때 컵이 놓였던 면을 몰라 아직 못 만든 미리 계획(그 회차). 컵이 면에 놓인 것을 본 판단 때 만든다. */
  private unprepared: { state: string; episode: string; t: number } | null = null;
  /** 컵 치우기 행동 때 컵이 아직 면 위가 아니어서 못 낸 판단(컵이 면에 놓인 첫 집 상태 변화 때 낸다). */
  private waiting: { episode: string; signal: FsmSelectionCause; text: string; seq: number } | null = null;
  /** 낸 실행이 있으면 그 회차와 치우는 컵(취소 Trigger를 받는다). */
  private dispatched: { episode: string; cup: string } | null = null;
  /** 미리 계획의 컵(기다리던 컵 치우기를 그 컵을 들면 내지 않는다). */
  private planned: string | null = null;
  /** 컵마다 마지막으로 놓였던 면. 녹화 모드는 컵을 들면 면이 지워진다(실제 U1203u 04-1: 31.1초 마시기 시작으로 음수 중에 들어갈 때 컵이 입에 있어
   *  미리 계획이 식탁에 다시 놓인 37.6초 뒤 40.2초에야 시작해 첫 명령이 45.6초였다). 미리 계획 입력도 이 면에 컵을 둔다(placedSurface). */
  private readonly surfaces = new Map<string, PlacedSurface>();
  private readonly done = new Set<string>();

  constructor(private readonly p: UserFsmActPorts) {}

  judgment(j: FsmJudgment): void {
    this.remember();
    this.prepareLate();
    // 기다리던 컵 치우기는 내기 전에 사람이 다시 앉거나 그 컵을 들면 내지 않는다(실행 중 취소와 같은 Trigger)
    if (this.cancelOf(j, this.planned) || (this.waiting?.signal.viewing && viewingWithdrawn(j, this.waiting.signal.viewing))) this.waiting = null;
    this.sendLate();
    const cancel = this.dispatched ? this.cancelOf(j, this.dispatched.cup) : null;
    if (cancel) {
      this.p.cancel({ kind: cancel });
      this.dispatched = null;
    }
    j.happened.forEach((h, i) => {
      const key = JSON.stringify([h.t, h.kind, h.trigger, h.action ?? null, h.from ?? null, h.to ?? null, h.device_id ?? null]);
      if (this.done.has(key)) return;
      this.done.add(key);
      // 그 사건 때 상태: 뒤 사건(행동 밖)의 첫 from(그때까지 상태가 바뀌지 않았다), 없으면 판단 뒤 상태
      const state = j.happened.slice(i + 1).find((x) => x.from !== undefined && x.kind !== "action")?.from ?? j.state;
      if (h.kind === "action" && h.action) this.act(h, state, j);
      else if (h.kind === "timer_start" && h.activity !== "watching_tv") this.p.notice(this.idOf(["wait", h.t, h.trigger]), WAIT_TEXT);
      else if ((h.kind === "move" || h.kind === "align") && h.to) this.enter(h.to, h.t, j.happened.some((x) => this.clears(x) && x.t === h.t && x.trigger === h.trigger && x.activity === h.activity));
    });
    // 들어간 때를 못 본 상태(처음 본 판단)도 지금 들어간 것으로 본다
    this.enter(j.state, j.observed_ms);
    if (this.done.size > 512) this.done.clear();
  }

  /** 실행 중 취소: sat down(chair), 또는 picked up cup의 근거 대상이 그 컵(cup). */
  private cancelOf(j: FsmJudgment, cup: string | null): FsmCancel["kind"] | null {
    const kind = Object.hasOwn(CANCEL_TRIGGERS, j.trigger) ? CANCEL_TRIGGERS[j.trigger]! : null;
    return kind === "picked_up" && (cup === null || j.evidence?.object !== cup) ? null : kind;
  }

  /** 집 상태가 바뀜(서버 거울, src/server/home/observe.ts): 판단 사이에 컵이 면에 놓여도 그 회차의 미리 계획을 만든다(판단은 몇 초에 한 번이다). */
  onWorld(): void {
    this.remember();
    this.prepareLate();
    this.sendLate();
  }

  /** 상태에 들어감: 그 상태에 컵 치우기 화살표가 있으면 그 컵의 계획을 새로 미리 만든다(앞 준비는 ManualPlan.prepare가 버린다).
   *  cleared: 컵 치우기 화살표로 들어왔다. 방금 낸 컵 치우기가 앞 회차의 미리 계획을 써야 해서 새로 만들지 않는다
   *  (실제 U1203t 04: 음수 끝에도 컵 치우기 화살표가 있어 새로 만들며 그 계획을 버려 첫 명령이 4초 늦었다). */
  private enter(state: string, t: number, cleared = false): void {
    if (this.at === state) return;
    this.at = state;
    this.unprepared = null;
    if (cleared) return;
    const clears = this.p.fsm().states.find((s) => s.id === state)?.next.some((e) => !!e.action && this.taskOf(e.action) === CLEAR_CUP);
    if (!clears) return;
    const episode = `${state}@${t}`;
    this.waiting = null;
    this.armed = episode;
    this.unprepared = { state, episode, t };
    this.prepareLate();
  }

  /** 그 회차의 미리 계획이 아직 없고 컵이 놓였던 면을 알면 만든다(실제 04: 처음 본 컵이 손에 있어 들어갈 때는 면을 몰랐다). */
  private prepareLate(): void {
    const u = this.unprepared;
    if (!u) return;
    if (this.armed !== u.episode) {
      this.unprepared = null;
      return;
    }
    const world = this.p.view();
    const cup = cupOfSurface(world, this.surfaces);
    const surface = cup ? cup.surface ?? this.surfaces.get(cup.id)?.surface : undefined;
    if (!cup || !surface) return;
    this.unprepared = null;
    this.planned = cup.id;
    this.p.prepare(this.record(CLEAR_CUP, cup.id, u.episode, ["prepare", u.episode], world, `${u.state} → ${CLEAR_CUP}`, u.t), surface);
  }

  /** 면 위에 놓인 컵의 그 면을 기억한다. */
  private remember(): void {
    for (const o of this.p.view().objects) if (o.cls === "cup" && o.surface && o.status !== "gone") this.surfaces.set(o.id, { surface: o.surface, label: o.surface_label ?? null });
  }

  /** 그 컵이 마지막으로 놓였던 면. 모르면 null. */
  placedSurface(id: string): PlacedSurface | null {
    return this.surfaces.get(id) ?? null;
  }

  /** state: 그때 상태. */
  private act(h: Happened, state: string, j: FsmJudgment): void {
    const task = this.taskOf(h.action!);
    if (!task) return;
    const trigger = h.viewing ? "TV power on + watching TV from the sofa" : h.trigger;
    const text = `${state} · ${trigger} → ${h.action}`;
    if (h.action === TV_OFF) return this.p.tvOff(this.idOf(["act", state, h.t, h.action, h.device_id ?? null]), h, j.observed_ms);
    // 컵 치우기 밖의 행동: 그 로봇 일 이름의 판단 기록(기존 계획 모드)
    if (task !== CLEAR_CUP) return this.p.submit(this.record(task, null, "", ["act", state, h.t, h.action], this.p.view(), text, j.observed_ms), h);
    if (h.viewing && viewingWithdrawn(j, h.viewing)) return;
    const episode = this.armed ?? `${state}@${h.t}`;
    this.armed = null;
    this.unprepared = null;
    this.waiting = { episode, signal: h, text, seq: j.observed_ms };
    this.sendLate();
  }

  /** 기다리는 컵 치우기를 컵이 면 위에 있으면 낸다. 판단 답이 같은 VLM 답의 집 상태 반영보다 먼저 올 수 있다(실제 07: 컵이 식탁 위로 바뀌기 0.2초 전). */
  private sendLate(): void {
    const w = this.waiting;
    if (!w) return;
    const world = this.p.view();
    if (w.signal.viewing) {
      const evidence = w.signal.viewing;
      const photo = world.household_photo;
      const device = world.devices.find(d => d.id === evidence.device_id);
      const poweredOff = device?.history.some(h => h.attr === "power" && h.to === "off" && h.seen_ms === undefined && h.at_ms > evidence.power_on_ms);
      const contradicted = photo?.sofa_viewing && photo.at_ms > evidence.watching_ms && contradictsViewing(photo.sofa_viewing, evidence);
      if (poweredOff || contradicted) {
        this.waiting = null;
        return;
      }
    }
    const cup = cupOnSurface(world);
    if (!cup) return;
    this.waiting = null;
    this.p.submit(this.record(CLEAR_CUP, cup.id, w.episode, ["act", w.episode, w.signal.t], world, w.text, w.seq), w.signal);
    this.dispatched = { episode: w.episode, cup: cup.id };
  }

  private clears(h: Happened): boolean {
    return h.kind === "action" && !!h.action && this.taskOf(h.action) === CLEAR_CUP;
  }

  private taskOf(action: string): string | null {
    return Object.hasOwn(ACTION_TASKS, action) ? ACTION_TASKS[action as keyof typeof ACTION_TASKS] : null;
  }

  /** 폰은 계획 id를 「plan:」을 넣어 64자까지 받는다. */
  private idOf(key: unknown[]): string {
    return "userfsm-" + createHash("sha256").update(JSON.stringify(key)).digest("base64url");
  }

  /** target: 치울 컵(컵 치우기만), episode: 미리 계획과 같은 회차. */
  private record(task: string, target: string | null, episode: string, key: unknown[], world: WorldView, text: string, seq: number): DecisionRecord {
    const atMs = this.p.now();
    const version = this.p.version();
    return {
      id: this.idOf(key), seq: Math.max(0, Math.round(seq)), atMs, textSent: text, finalTime: new Date(atMs).toISOString(), status: "valid", prediction: null,
      action: task, tasks: [task], world: decisionWorld(world), memoryVersion: version,
      ...(target ? { manualCup: { target, episode, policyVersion: version, selection: "carry_cup" as const, userFsm: true as const } } : {}),
    };
  }
}

// 사용자 FSM 판단 노드: World State 사진이나 /perception/keywords의 판단 글을 받아 Trigger Perception → 사용자 FSM으로 넘긴다.
// 가전 바뀜(/device/changes의 TV 전원)은 가전 Trigger(「tv on」·「tv off」)로 runner에 들어간다. 카메라로 본 화면 켜짐은 판단 글에 이미 있어 넣지 않는다.
// 판단마다 /userfsm/happened 하나를 낸다(기록 노드가 기록 DB userfsm 줄로 남긴다). 실시간 폰과 녹화 재생은 같은 길이고,
// 녹화 재생만 판단 LLM 답을 녹화 자리마다 저장해 다시 쓴다(recorded.ts).
// 판단은 하나씩 차례로 한다. 앞 판단이 도는 동안 온 사진은 가장 새 것 하나만 기다린다: 판단 글은 사진마다 만들고, start·end 줄이 10초 남아
// 다음 판단에서 「(new)」로 보이므로 변화를 놓치지 않는다.
// 세는 중인 타이머는 끝나는 때 알람으로 그 시각의 Timeout을 처리해 낸다(다음 사진 판단을 기다리면 VLM · 판단 LLM 지연만큼 늦다, 실제 08: 4.8초).
// 끝 전에 찍은 사진의 판단이 돌거나 기다리면 알람은 그 판단 뒤로 미룬다: 그 사진의 Trigger(Stop_Timer 등)가 사진 시각 순서로 먼저다.
import { Outbox, realClock, type Bus, type Clock } from "../../bus/index.js";
import type { Body } from "../../bus/index.js";
import type { KeywordSource } from "../../contract/photo-keywords.js";
import type { FsmTimerTrace, JudgmentStore, RecordingAt, SofaViewingObservation, TvVacancyObservation, UserFsmJudgment } from "../../contract/userfsm.js";
import type { HouseholdPhoto, WorldChange, WorldView } from "../../contract/world.js";
import { observedPower } from "../../devices/index.js";
import { HOUSEHOLD_KINDS } from "../../devices/kinds.js";
import { cameraSource } from "../../shared/manual-learning.js";
import { startWorldMirror, type WorldMirror } from "../../world/index.js";
import { CAMERA_TRIGGERS, SPEECH_TRIGGERS, STATES } from "../keyword/lists.js";
import { KeywordGraph } from "../keyword/text.js";
import type { FsmLlm } from "../llm/index.js";
import { TIMEOUT, type Lang, type UserFsm } from "./fsm.js";
import { TriggerPicker, type PickLists } from "./pick.js";
import { recordedComplete } from "./recorded.js";
import { UserFsmRunner } from "./run.js";
import type { ApplianceTrigger } from "./sofa-viewing.js";

/** 판단 LLM이 고르는 목록: 상태와 카메라·말 Trigger(가전 Trigger는 허브에서 바로 온다). */
export const PICK_LISTS: PickLists = {
  states: [...STATES], triggers: Object.entries({ ...CAMERA_TRIGGERS, ...SPEECH_TRIGGERS }).map(([name, rule]) => ({ name, rule })),
};

type Complete = Pick<FsmLlm, "complete">["complete"];
type Job = { at: number; captured?: number; text: string; sofa?: SofaViewingObservation; session?: string };

/** 들은 말 줄을 판단 글에 남기는 시간(KeywordGraph 기본 창과 같다). */
const HEARD_MS = 10_000;

export interface JudgeOptions {
  llm: Pick<FsmLlm, "complete">;
  lists: PickLists;
  keywordSource?: KeywordSource;
  judgmentEnabled?: boolean;
  /** 지금 쓰는 사용자 FSM(판본이 바뀌면 다른 객체). */
  fsm: () => UserFsm;
  /** 판단 글 시각의 시간대(분). */
  offsetMinutes: number;
  lang?: Lang;
  publish: (b: UserFsmJudgment) => void;
  judged?: (b: UserFsmJudgment, timers: readonly FsmTimerTrace[]) => void;
  /** 녹화 재생: 판단 답 저장소와 사진 시각 → 녹화 자리. */
  recording?: { store: JudgmentStore; at: RecordingAt };
  log?: (s: string) => void;
  /** 사진 시각과 같은 시계(타이머 끝 알람). 없으면 실제 시계. */
  clock?: Clock;
}

/** 근거가 문자열 칸뿐인 객체면 그대로, 아니면 없음. */
function evidenceOf(result: object): Record<string, string> | undefined {
  const e = (result as { evidence?: unknown }).evidence;
  if (!e || typeof e !== "object" || Array.isArray(e)) return undefined;
  const pairs = Object.entries(e as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][];
  return pairs.length ? Object.fromEntries(pairs) : undefined;
}

export class UserFsmJudge {
  private readonly graph: KeywordGraph;
  private readonly picker: TriggerPicker;
  private fsmNow: UserFsm;
  private runner: UserFsmRunner;
  private lastSerial: number | null = null;
  private waiting: Job | null = null;
  private activeCaptureSession: string | undefined;
  private keywordSession: string | undefined;
  private pickedSession: string | undefined;
  private latestSofa: SofaViewingObservation | undefined;
  private readonly power = new Map<string, ApplianceTrigger>();
  private running: Promise<void> | null = null;
  private heard: WorldChange[] = [];
  /** 지금 판단하는 사진의 촬영 시각(녹화 답 열쇠). */
  private photoMs: number | null = null;
  /** 멈추면(stop) 도는 LLM 요청을 끊는다. */
  private readonly abort = new AbortController();
  /** 세는 중인 타이머의 끝 알람(끝 시각이 바뀌면 다시 건다). */
  private alarm: { end: number; cancel: () => void } | null = null;
  /** 도는 판단의 사진 촬영 시각(판단이 끝나면 null). */
  private judging: number | null = null;

  constructor(private readonly o: JudgeOptions) {
    this.graph = new KeywordGraph({ offsetMinutes: o.offsetMinutes, windowMs: HEARD_MS });
    const rec = o.recording;
    // 모든 판단 요청에 멈춤 신호를 단다(끊긴 답은 녹화 답으로 저장하지 않는다)
    const base: Complete = (messages, g, role, timeoutMs, call = {}) => o.llm.complete(messages, g, role, timeoutMs,
      { ...call, signal: call.signal ? AbortSignal.any([call.signal, this.abort.signal]) : this.abort.signal });
    const llm: Pick<FsmLlm, "complete"> = { complete: rec
      ? recordedComplete(base, rec.store, () => {
        const at = this.photoMs;
        const where = at === null ? null : rec.at(at);
        return where && at !== null ? { ...where, atMs: at } : null;
      }, o.offsetMinutes)
      : base };
    this.picker = new TriggerPicker(llm, o.lists, { offsetMinutes: o.offsetMinutes, lang: o.lang });
    this.fsmNow = o.fsm();
    this.runner = new UserFsmRunner(this.fsmNow);
  }

  /** 지금 사용자 FSM 상태. */
  get state(): string { return this.runner.state; }

  tvVacancy(observation: TvVacancyObservation): boolean {
    if (this.abort.signal.aborted || this.o.fsm() !== this.fsmNow) return false;
    const timers: FsmTimerTrace[] = [];
    const happened = this.runner.tvVacancy(observation, timers);
    const event = happened[0];
    if (!event) return false;
    const judgment: UserFsmJudgment = { observed_ms: observation.t, trigger: event.trigger, rejected: [], happened,
      ...(observation.kind === "stop" ? { evidence: { reason: observation.reason } } : {}), ...this.after() };
    this.o.judged?.(judgment, timers);
    this.o.publish(judgment);
    return true;
  }

  /** 받은 집 상태 변화: 들은 말만 판단 글에 쓴다. */
  changes(list: readonly WorldChange[]): void {
    if (this.o.judgmentEnabled === false || this.o.keywordSource === "yolo") return;
    for (const c of list) if (c.kind === "heard") this.heard.push(c);
  }

  /** 가전 Trigger. runner가 카메라 시각이 이 시각을 지날 때 차례대로 처리한다. */
  device(signal: ApplianceTrigger): void {
    if (signal.deviceId) {
      const previous = this.power.get(signal.deviceId);
      if (!previous || previous.t <= signal.t) this.power.set(signal.deviceId, signal);
    }
    this.runner.appliance(signal);
  }

  observeSofa(shot: HouseholdPhoto): SofaViewingObservation | undefined {
    if (!shot.sofa_viewing || this.abort.signal.aborted) return;
    const photo = { t: shot.at_ms, frame_id: shot.id, observation: shot.sofa_viewing };
    if (!this.latestSofa || photo.t >= this.latestSofa.t) this.latestSofa = photo;
    this.runner.observeSofa(photo);
    return photo;
  }

  /** 집 상태. 새 집 사진(VLM 답)일 때만 판단한다(250ms 다시 냄·사진 없는 판본은 넘긴다). */
  photo(view: WorldView): void {
    const shot = view.household_photo;
    if (this.abort.signal.aborted || !shot || shot.serial === this.lastSerial) return;
    this.lastSerial = shot.serial;
    const sofa = this.observeSofa(shot);
    if (this.o.judgmentEnabled === false || this.o.keywordSource === "yolo") return;
    this.heard = this.heard.filter((c) => c.at_ms >= shot.at_ms - HEARD_MS);
    this.waiting = { at: shot.at_ms, text: this.graph.text(view, this.heard, shot.at_ms), sofa };
    this.pump();
  }

  keywordSessionChanged(session: string): void {
    this.activeCaptureSession = session;
    this.keywordSession = session;
    this.waiting = null;
  }

  keywords(result: Body<"/perception/keywords">): void {
    if (this.abort.signal.aborted || this.o.judgmentEnabled === false || this.o.keywordSource !== result.source) return;
    if (this.activeCaptureSession && this.activeCaptureSession !== result.session) return;
    this.keywordSession = result.session;
    const at = result.epoch_ms;
    const sofa = this.latestSofa && this.latestSofa.t <= at ? this.latestSofa : undefined;
    this.waiting = { at, captured: result.captured_ms, text: result.text, session: result.session, sofa };
    this.pump();
  }

  /** 새 판단을 막고 도는 LLM 요청을 끊는다(서버 닫기의 새 일 막기). */
  stop(): void {
    this.waiting = null;
    this.abort.abort();
    this.alarm?.cancel();
    this.alarm = null;
  }

  /** 기다리는 판단이 다 끝나면 풀린다. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private pump(): void {
    if (this.running || !this.waiting) return;
    const job = this.waiting;
    this.waiting = null;
    this.judging = job.at;
    this.running = this.judge(job)
      .catch((e: Error) => { if (!this.abort.signal.aborted) this.o.log?.(`[userfsm] 판단 실패: ${e.message}`); })
      .finally(() => { this.running = null; this.judging = null; this.arm(); this.pump(); });
  }

  private async judge(job: Job): Promise<void> {
    const fsm = this.o.fsm();
    if (fsm !== this.fsmNow) {
      this.fsmNow = fsm;
      this.runner = new UserFsmRunner(fsm);
      for (const signal of this.power.values()) this.runner.appliance({ ...signal, initial: true });
      if (job.sofa) this.runner.observeSofa(job.sofa);
    }
    if (job.session && job.session !== this.pickedSession) {
      this.picker.reset();
      this.pickedSession = job.session;
    }
    this.photoMs = job.captured ?? job.at;
    let picked;
    try { picked = await this.picker.pick(job.text, job.at, this.runner.fromStates(), fsm); } finally { this.photoMs = null; }
    if (this.abort.signal.aborted || (job.session && job.session !== this.keywordSession)) return;
    const timers = this.o.judged ? [] : undefined;
    const happened = this.runner.camera(picked.result, job.at, timers);
    const evidence = picked.result.trigger !== "none" ? evidenceOf(picked.result) : undefined;
    const judgment: UserFsmJudgment = {
      observed_ms: job.captured ?? job.at, trigger: picked.result.trigger, ...(evidence ? { evidence } : {}), ...(picked.result.state ? { said: picked.result.state } : {}),
      ...(picked.result.states ? { said_states: [...picked.result.states] } : {}),
      ...(job.sofa ? { sofa_viewing: job.sofa } : {}), rejected: picked.rejected, happened, ...this.after(),
    };
    this.o.publish(judgment);
    if (timers) this.o.judged?.(judgment, timers);
  }

  /** 판단 뒤 사용자 FSM 칸: 마지막 상태·켜진 활동·가장 이른 타이머 끝·활동마다 타이머 끝. */
  private after(): Pick<UserFsmJudgment, "state" | "activities" | "timer_end_ms" | "timer_ends"> {
    const timerEnd = this.runner.timerEnd();
    const timerEnds = this.runner.timerEnds();
    return { state: this.runner.state, activities: Object.fromEntries(this.runner.activities), ...(timerEnd !== null ? { timer_end_ms: timerEnd } : {}),
      ...(Object.keys(timerEnds).length ? { timer_ends: timerEnds } : {}) };
  }

  /** 세는 중인 타이머의 끝 시각에 알람을 건다. 타이머가 멈췄거나 없으면 걸어 둔 알람을 거둔다. */
  private arm(): void {
    const end = this.runner.timerAlarmEnd();
    if (this.alarm?.end === end) return;
    this.alarm?.cancel();
    this.alarm = null;
    if (end === null || this.abort.signal.aborted) return;
    const clock = this.o.clock ?? realClock;
    this.alarm = { end, cancel: clock.after(Math.max(0, end - clock.now()), () => this.ring(end)) };
  }

  /** 타이머 끝: 그 시각의 Timeout을 처리해 판단 하나로 낸다(LLM이 고른 것이 아니라 trigger는 Timeout, said 없음).
   *  끝 전 사진의 판단이 돌거나 기다리면 미룬다(그 판단이 끝나면 pump가 다시 건다). */
  private ring(end: number): void {
    this.alarm = null;
    if (this.abort.signal.aborted) return;
    if ([this.judging, this.waiting?.at].some((at) => at != null && at <= end)) return;
    const timers = this.o.judged ? [] : undefined;
    const happened = this.runner.clock(end, timers);
    const judgment = { observed_ms: end, trigger: TIMEOUT, rejected: [], happened, ...this.after() };
    if (happened.length) this.o.publish(judgment);
    if (timers && (happened.length || timers.length)) this.o.judged?.(judgment, timers);
    this.arm();
  }
}

/** /device/changes → 가전 Trigger. 시작 상태와 같은 전원의 다시 냄은 Trigger가 아니고, 카메라로 본 화면은 판단 글로 간다. */
export class ApplianceTriggers {
  private readonly power = new Map<string, { power: "on" | "off"; verified: boolean; t: number }>();
  from(event: Body<"/device/changes">): ApplianceTrigger | null {
    if (event.note.kind !== HOUSEHOLD_KINDS.viewerPower) return null;
    const fact = observedPower(event);
    if (!fact || cameraSource(fact.source)) return null;
    const before = this.power.get(event.id);
    const verified = fact.source !== "twin";
    if (!before || fact.observed >= before.t) this.power.set(event.id, { power: fact.power, verified, t: fact.observed });
    const initial = event.note.initial || before?.power === fact.power;
    if (initial && (!verified || before?.verified)) return null;
    return { trigger: `${HOUSEHOLD_KINDS.viewerPower} ${fact.power}`, t: fact.observed,
      ...(verified ? { deviceId: event.id } : {}), ...(initial ? { initial: true } : {}) };
  }
}

/** 판단 노드를 준비한다(구독까지, 시작은 띄우는 곳이 모든 노드를 준비한 뒤). */
export async function startUserFsmNode(o: Omit<JudgeOptions, "publish"> & { bus: Bus; epoch: { boot: string; home: string }; clock?: Clock; log: (s: string) => void }):
  Promise<{ mirror: WorldMirror; judge: UserFsmJudge; drain: (ms: number) => Promise<boolean> }> {
  let out: Outbox | undefined;
  const judge = new UserFsmJudge({ ...o, publish: (b) => { out?.push("/userfsm/happened", b); } });
  const appliances = new ApplianceTriggers();
  const mirror = await startWorldMirror({
    bus: o.bus, epoch: o.epoch, name: "userfsm", clock: o.clock, log: o.log,
    routes: (node) => {
      out = new Outbox(node, { clock: o.clock ?? realClock, log: o.log });
      node.on("/device/changes", (event) => {
        const x = appliances.from(event);
        if (x) judge.device(x);
      });
      node.on("/world/household_photo", ({ photo }) => { judge.observeSofa(photo); });
      if (o.keywordSource === "yolo" && o.judgmentEnabled !== false) node.on("/perception/keywords", (result) => judge.keywords(result));
    },
    onChanges: (changes) => judge.changes(changes),
    onView: (view) => judge.photo(view),
    onPhoto: (view) => judge.photo(view),
  });
  /** 도는 판단을 기다린 뒤 보낼 줄을 비운다. 기한(ms) 안에 다 끝나면 true. */
  const drain = async (ms: number) => {
    const end = Date.now() + ms;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const judged = await Promise.race([judge.idle().then(() => true), new Promise<false>((r) => { timer = setTimeout(() => r(false), ms); })]);
    clearTimeout(timer);
    return judged && ((await out?.drain(Math.max(0, end - Date.now()))) ?? true);
  };
  return { mirror, judge, drain };
}

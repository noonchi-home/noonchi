// 집 하나의 실행 묶음: twin 데이터 → 허브(신호 출처로 감쌈) → 정책·에이전트 → 배치·기준점 → 관찰 흐름·World State·판단·실행 추적·보기 담당(관찰 모드)·계획 → 앱 → 폰 서버.
// 승인 기억(runtime/homes/<집>/approvals.json, src/agent/approval.ts)은 집마다 하나이고 정책(가전 명령)과 실행 추적(PAM 계획)이 같이 쓴다.
// 집을 바꾸면 이 묶음을 통째로 닫고 새로 만든다(src/server/start.ts). 앱은 직접 듣지 않고, 껍데기 서버가 요청을 넘긴다(shell.ts).
// 파일 나눔(src/server/home/): index.ts 조립(도메인별 잇기를 차례대로 부름)·앱·닫기 차례, core.ts 안쪽 공유 객체 HomeCore, devices.ts 가전·허브·ThinQ,
// agent.ts 정책·에이전트·외부 연락·계획 모드·관찰 모드·초점, phone.ts 실제 폰, act.ts 계획·판단·실행 추적·보기 담당, observe.ts World State·관찰 흐름·주기 타이머, say.ts 말풍선 카드.

import { join } from "node:path";
import { ManualLearning, publicReflection, type DeviceNote, type HistoryDb, type ReflectResult } from "../../brain/index.js";
import type { HistoryWriter } from "../../record/index.js";
import type { Bus, Clock } from "../../bus/index.js";
import type { BrainLog, ReadyView } from "../../contract/events.js";
import type { PlanView } from "../../contract/plan.js";
import type { DayView, FinishResult } from "../../contract/reflection.js";
import type { ControlMode } from "../../contract/setup.js";
import type { StationMap } from "../../contract/stations.js";
import type { DeviceHub, DeviceState } from "../../contract/devices.js";
import type { RelayLink, SignalHub, SignalSource, ThinqLink } from "../../devices/index.js";
import type { LayoutEditor, TwinData } from "../../layout/index.js";
import type { PipelineInject } from "../../observe/index.js";
import type { StartStore } from "../../phone/index.js";
import { CameraTrackRecorder } from "../../phone/index.js";
import type { Agent, Policy } from "../../agent/index.js";
import type { HubKind, MatterTransport, StartHubOptions } from "../hubFactory.js";
import { prepareAct, startAct, startLooker, startPlans } from "./act.js";
import { captionOf } from "../../act/index.js";
import { startAgent, watchFocus } from "./agent.js";
import { preparePhone, startPhone } from "./phone.js";
import { drainNodes, startPipeline, startWorld, startNodes, stopNodes } from "./observe.js";
import { onReflection, sayTimer, startSay } from "./say.js";
import { setLink, setRelay, startDevices } from "./devices.js";
import { shotSigner } from "../routes/home-shots.js";
import { HomeCore } from "./core.js";
import { deliveries, traceRevisions } from "./node-deliveries.js";
import { listHomes, validateStations, withFootprints } from "../../layout/index.js";
import { createApp, type TwinHomeApp } from "../app.js";
import { HomeTrace } from "./trace.js";
import { startUserFsmAct, userFsmNight } from "./userfsm.js";
import { homeBusy, homeDayMoved } from "../finish-day.js";
import { eyeWalkerOf } from "./walking.js";

export { phoneVideoDir } from "./phone.js";

type Env = Record<string, string | undefined>;

/** 기록 DB와 기록기(src/brain/history/recorder.ts)에 넘기는 곳. 서버(start.ts)가 만들고 집을 바꿔도 같은 것을 쓴다. */
export interface HomeHistory {
  /** 읽기 연결(서버에서는 읽기 전용). 쓰기는 write로 한다. */
  db: HistoryDb;
  /** 기록 DB 쓰기 함수 묶음(HistoryWriter, 서버에서는 기록 작업 스레드가 쓴다). */
  write: HistoryWriter;
  device(s: DeviceState, note?: DeviceNote): void;
  brain(l: BrainLog): void;
  plan(p: PlanView): void;
  /** 그날을 반성한다(POST /api/reflection/run). 이미 반성 중이면 409. */
  reflect(day: string): Promise<ReflectResult>;
  /** 시스템 날짜 상태(GET /api/day, 접속 때 day 메시지). */
  day(): DayView;
  /** 하루 마치기(POST /api/day/finish, FINISH_DAY=1일 때만). */
  finishDay?(day: string): Promise<FinishResult>;
}

export interface HomeContext {
  savedStations?: (home: string, defaults: StationMap) => StationMap;
  env: Env;
  log: (line: string) => void;
  runtimeDir: string;
  /** 폰 서버 포트. 집을 바꿔도 처음 잡은 포트를 다시 쓴다. */
  phonePort?: number;
  /** 집 id·기기 id → 저장해 둔 신호 출처. */
  sources: (homeId: string, deviceIds: string[]) => Record<string, SignalSource>;
  importer?: StartHubOptions["importer"];
  matter?: Record<string, unknown>;
  /** 시험용: 관찰 흐름의 감지기·VLM·시계. */
  brain?: PipelineInject;
  clock?: Clock;
  /** 시험용: 처음 하는 일 묻기를 켜 본다. 없으면 ASK_FIRST_TIME(끔). */
  askFirst?: boolean;
  /** 폰 포트로 이어진 https 주소 찾기(tailscale serve). */
  servedPhoneUrls?: (phonePort: number) => Promise<string[]>;
  /** 지금 운영 모드(/api/health). 없으면 시험 모드. */
  mode?: () => ControlMode;
  /** 관찰 학습 중인가(src/server/learning.ts, /api/health learning). 집을 바꿔도 같은 값이다. */
  learning(): boolean;
  /** 대시보드·설정 화면 폴더. 없으면 React 빌드(ui/dist). */
  webDir?: string;
  /** 허용할 브라우저 출처(ALLOWED_ORIGINS). 없으면 이 PC만. */
  allowOrigin?: (origin: string) => boolean;
  /** 계획 보내기 토큰(PLAN_TOKEN). */
  planToken?: string;
  /** 준비 상태(/api/health ready). 집을 바꿔도 같은 것을 쓴다. */
  ready?: () => Promise<ReadyView>;
  /** 기록 DB·기록기·반성. */
  history: HomeHistory;
  /** 노드 통로(서버가 기동마다 하나 연다, 집을 바꿔도 같다). */
  bus: Bus;
  /** 집을 열 때마다 새 세대(기동, <집 id>#<연 횟수>). */
  epochOf: (homeId: string) => { boot: string; home: string };
}

export interface HomeRuntime {
  stationMap(): StationMap | null;
  checkedStations(raw: unknown): StationMap;
  setStations(map: StationMap): void;
  twin: TwinData;
  /** 숨은 세계(실제 시뮬레이터). 엔진·화면은 signals로 읽는다. */
  hub: DeviceHub;
  signals: SignalHub;
  hubKind: HubKind;
  transport?: MatterTransport;
  warnings: string[];
  policy: Policy;
  agent: Agent;
  layout?: LayoutEditor;
  /** 폰 위치 맞추기 시작 위치 저장소(집 scene.json이 있을 때). */
  start?: StartStore;
  app: TwinHomeApp;
  twinDir: string;
  phoneUrls: string[];
  /** 폰 서버가 실제로 잡은 포트(PHONE_PORT가 없으면 undefined). */
  phonePort?: number;
  /** ThinQ 연결을 바꾼다(실제 모드). 이전 연결은 멈추고, 새 연결은 붙인 뒤 읽기를 시작한다. null이면 뗀다. */
  setLink(link: ThinqLink | null): void;
  /** TV 중계 연결을 바꾼다(실제 모드, TV_RELAY_*). 이전 연결은 멈추고, 새 연결은 붙인 뒤 읽기를 시작한다. null이면 뗀다. */
  setRelay(link: RelayLink | null): void;
  /** 폰이 지금 재생 중인 녹화 원본과 위치(녹화 읽기 연결이 읽는다, src/devices/relay/recorded.ts). 재생 중이 아니면 null. */
  recordingNow(): { ref: string; offsetMs: number } | null;
  /** 반성 사건(src/server/start.ts가 넘긴다): 말풍선 카드가 20초 동안 배운 습관을 말한다. */
  onReflection(event: Extract<BrainLog, { type: "reflection" }>): void;
  /** 관찰 학습이 바뀌었다(src/server/start.ts가 넘긴다): 대시보드와 연결된 폰에 알린다. */
  learningChanged(on: boolean): void;
  /** 끝나지 않은 일이 있는가(src/server/finish-day.ts busyNow): 하루 마치기를 막는다. */
  busy(): boolean;
  /** 하루 마치기 동안 판단·습관 방문을 멈춘다. */
  hold(on: boolean): void;
  /** 하루를 넘긴 뒤: 판단 기억·도움 습관을 새로 읽고, 넘기기 전 반성이 배운 것을 말풍선이 말한다. */
  dayMoved(event: Extract<BrainLog, { type: "reflection" }> | null): void;
  /** 닫지 않고 비운다(닫기와 같은 차례: 발행 줄 → 집 상태 → 거울). 기한(ms) 안에 다 비우면 true. */
  settle(ms: number): Promise<boolean>;
  close(): Promise<void>;
}

/** homeId가 없으면 기본 집. 실패하면 만든 것을 닫고 던진다. 도메인별 잇기는 서로의 결과를 쓰므로 이 차례를 지킨다. */
export async function startHome(homeId: string | undefined, ctx: HomeContext): Promise<HomeRuntime> {
  const core = new HomeCore(ctx);
  await startDevices(core, homeId);
  core.epoch = ctx.epochOf(core.twin.home.id);
  core.trace = new HomeTrace(core.epoch.boot + ":" + core.epoch.home, () => core.nowMs(), m => {
    core.app?.broadcast(m);
    const manual=core.manual;
    if (!manual) return;
    for (const row of m.rows) {
      void ctx.history.write.add("household",core.nowMs(),row.name,{subject:manual.session,
        data:{event:"agent_trace",home_id:core.twin.home.id,seq:manual.cursor,row}})
        .catch((err: Error)=>ctx.log(`Agent Trace 기록 실패: ${err.message}`));
    }
  });
  core.trace.objects = () => core.view()?.objects ?? [];
  core.trace.surfaces = () => core.surfaces();
  for (const state of core.signals.states()) core.trace.device(state, core.specOf.get(state.id)?.kind, true);
  try {
    const session = ctx.env.NOONCHI_LEARNING_SESSION?.trim();
    if (session) core.manual = new ManualLearning(join(ctx.runtimeDir, "manual-learning.db"), session, core.twin.home.id);
    startAgent(core);
    preparePhone(core);
    startPlans(core);
    if (core.scene && ctx.savedStations) {
      const defaults = core.scene.stations;
      const saved = ctx.savedStations(core.twin.home.id, defaults);
      if (saved !== defaults) core.scene.stations = checkedStations(core, saved);
    }
    startWorld(core);
    prepareAct(core);
    startUserFsmAct(core);
    startSay(core);
    if (core.world) {
      const emit = startAct(core);
      await startNodes(core, emit);
      await startPipeline(core, emit);
      startLooker(core, emit);
    }
    sayTimer(core);
    startApp(core);
    if (core.phoneOn) await startPhone(core);
    watchFocus(core);
    return runtime(core);
  } catch (e) {
    await core.phone?.close().catch(() => {});
    await core.app?.close().catch(() => {});
    core.trace?.close();
    clearInterval(core.decideTimer);
    core.decider?.stop();
    core.userFsmNode?.judge.stop();
    core.thoughts?.close();
    core.tracker?.stop();
    core.looker?.stop();
    core.looks?.close(); core.brainPlans?.close(); core.goalPlans?.close();
    core.unsubWorld();
    await core.pipeline?.close().catch(() => {});
    await stopNodes(core).catch(() => {});
    core.manual?.close();
    core.userFsmVersions?.close();
    core.unsubHistory();
    await core.signals.stop().catch(() => {});
    throw e;
  }
}

/** 새로 붙은 대시보드에 다시 보낼 오늘(시스템 날짜) 마지막 반성 사건: 기록 DB reflection 줄에서 읽는다(합성 판본도 같다).
 *  오늘 줄이 없고 오늘이 하루 마치기로 넘어온 날이면 넘기기 전 날의 반성 줄을 보낸다. 모델이 쓴 글은 뺀다(publicReflection). */
function todayReflection(db: HistoryDb): BrainLog[] {
  const today = db.dayOf(Date.now());
  const skip = db.skips().find((s) => s.to === today);
  const row = db.list({ day: today, kinds: ["reflection"], latest: true, limit: 1 })[0]
    ?? (skip ? db.list({ kinds: ["reflection"], latest: true, limit: 50 }).reverse().find((r) => (r.data as { day?: string } | null)?.day === skip.from) : undefined);
  if (!row) return [];
  const data = (row.data ?? {}) as Partial<Extract<BrainLog, { type: "reflection" }>>;
  return [publicReflection({
    type: "reflection", at_ms: row.at_ms, day: data.day ?? row.day, ok: data.ok === true, version: data.version ?? null, applies_day: data.applies_day ?? null, text: row.text,
    ...(data.learned ? { learned: data.learned } : {}), ...(data.active ? { active: data.active } : {}), ...(data.dropped ? { dropped: data.dropped } : {}),
    ...(data.rejected ? { rejected: data.rejected } : {}),
  })];
}

/** 앱(HTTP·WebSocket 경로)을 만든다. 실제 폰에 낸 지금 명령, 마지막 판단, 마지막 물체 모양(seen)은 새로 붙은 대시보드에도 보낸다. */
function startApp(core: HomeCore): void {
  const { ctx, twin, signals, policy, agent, layout, feed, startStore, plans } = core;
  const { log, history } = ctx;
  const { home } = twin;
  const observe = core.pipeline;
  const worldNow = core.world ? (() => core.view()!) : undefined;
  core.app = createApp({
    nodeDeliveries: core.manual ? q => deliveries(history.db, core.manual!.session, home.id, q) : undefined,
    sessionTrace: core.manual ? q => traceRevisions(history.db,core.manual!.session,home.id,q) : undefined,
    manualVideoDir: core.manual ? ctx.env.PHONE_VIDEO_DIR?.trim() : undefined,
    cameraTrack: core.manual && ctx.env.PHONE_VIDEO_DIR?.trim()
      ? new CameraTrackRecorder(ctx.env.PHONE_VIDEO_DIR.trim(), home.id, () => core.lastEye, () => core.nowMs(),
        (position, yawDeg) => core.phone?.startAt({ position, yawDeg }) ?? false, (points) => eyeWalkerOf(core).points(points)) : undefined,
    hub: signals, policy, agent, rooms: twin.rooms, twinDir: home.outDir, viewerDir: home.viewerDir, libraryDir: home.libraryDir, hubKind: core.started.kind, log, eye: feed,
    brain: observe ? { status: () => ({ ...observe.status(), look: core.looker?.status() ?? null }) } : undefined, world: worldNow ?? undefined,
    home: { id: home.id, name: home.name }, homes: listHomes(twin.dir), layout: layout?.editor, phoneUrls: () => core.phoneUrls,
    phonePortal: () => core.phone ?? null, mode: ctx.mode, learning: () => ctx.learning(), webDir: ctx.webDir, allowOrigin: ctx.allowOrigin, planToken: ctx.planToken, ready: ctx.ready,
    start: startStore && { get: () => startStore.get(), save: (raw) => startStore.save(raw), preview: (raw) => startStore.preview(raw), clear: () => startStore.clear() },
    manual: core.manual ?? undefined, sceneRuntimeDir:ctx.runtimeDir,
    userFsm: { now: () => ({ ...core.userFsmVersions?.latest(), state: core.userFsmNode?.judge.state ?? null }), night: () => userFsmNight(core) }, signShot:shotSigner(ctx.runtimeDir,ctx.env),
    localizeStatus: () => core.localizer?.status() ?? null,
    phoneSync: () => core.phone?.syncState() ?? null,
    plan: plans, history: history.db, reflect: history.reflect, day: history.day, finishDay: history.finishDay, scene: () => core.scene && withFootprints(layout?.editor ? { ...core.scene, objects: layout.editor.objects() } : core.scene, (type) => layout?.catalog.get(type)?.footprint),
    bakedScene: () => core.scene && withFootprints(core.scene, (type) => layout?.catalog.get(type)?.footprint),
    brainLast: () => [...todayReflection(history.db), ...(core.lastDecision ? [core.lastDecision] : [])], thoughtLast: () => core.thoughts?.last() ?? null, seenLast: () => core.lastSeen, say: () => ({ text: core.said }),
    goalLast: () => core.goal,
    habitLast: () => core.habit,
    personLast: () => core.person?.last() ?? null,
    robotLast: () => {
      const state = core.tracker?.robotLast() ?? null;
      return state && { type: "robot", ...state };
    },
    phoneCommand: () => captionOf(core.command),
    traceLast: () => core.trace!.snapshot(),
  });
  core.speak();
}

/** 띄운 집: 반성 사건·ThinQ 연결 바꾸기·닫기. */
function checkedStations(core: HomeCore, raw: unknown): StationMap {
  if (!core.scene) throw new Error("집 평면도를 먼저 준비해 주세요.");
  const editor = core.layout?.editor;
  const scene = editor ? { ...core.scene, objects: editor.objects() } : core.scene;
  return validateStations(raw, scene, type => editor?.typeInfo(type)?.footprint);
}

function runtime(core: HomeCore): HomeRuntime {
  const { twin, started, signals, policy, agent, planner, layout, feed, ctx } = core;
  const { log } = ctx;
  const appNow = core.app!;
  const phoneNow = core.phone;
  return {
    twin, hub: started.hub, signals, hubKind: started.kind, transport: started.transport, warnings: started.warnings, policy, agent, layout: layout?.editor,
    start: core.startStore, app: appNow, twinDir: twin.home.outDir, phoneUrls: core.phoneUrls, phonePort: core.phonePort,
    stationMap: () => core.scene?.stations ?? null,
    checkedStations: raw => checkedStations(core, raw),
    setStations(map) { core.setStations(map); },
    learningChanged(on) {
      core.app?.broadcast({ type: "learning", on });
      core.phone?.setLearning(on);
    },
    onReflection(event) {
      onReflection(core, event);
    },
    busy: () => homeBusy(core),
    hold(on) { core.finishing = on; },
    dayMoved(event) {
      homeDayMoved(core, event, (e) => onReflection(core, e));
    },
    setLink(next) {
      setLink(core, next);
    },
    recordingNow: () => core.phone?.recordingNow() ?? null,
    setRelay(next) {
      setRelay(core, next);
    },
    // 노드를 비운 뒤, 남은 기한 안에 기록 쓰기가 커밋되기를 기다린다(시험이 settle 뒤 바로 읽는다)
    settle: async (ms) => {
      if (core.closed) return true;
      const end = Date.now() + ms;
      const drained = await drainNodes(core, ms);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), Math.max(0, end - Date.now())); });
      const flushed = await Promise.race([ctx.history.write.flush().then(() => true as const), late]);
      clearTimeout(timer);
      return drained && flushed;
    },
    async close() {
      if (core.closed) return;
      core.closed = true;
      // 한 단계가 실패해도 나머지(특히 폰 포트·허브)는 닫는다. 새 집이 같은 포트를 다시 잡아야 한다.
      // 먼저 새 일을 막는다: 판단·계획 진행(판단 타이머·실행 추적·관찰 모드·계획 모드)을 멈추고 정책을 닫아 가전 명령을 막는다.
      // 그다음 외부 연락: 차례를 기다리던 연락은 취소로 기록하고, 보내는 중인 연락은 끝난 뒤 닫는다(기록 DB·말풍선·폰·앱 답 길은 아직 열려 있다)
      const steps: [string, () => unknown][] = [
        ["새 일 막기", () => { policy.close(); core.progress.close(); core.looks?.close(); core.brainPlans?.close(); core.goalPlans?.close(); clearInterval(core.decideTimer); core.decider?.stop(); core.userFsmNode?.judge.stop(); core.tracker?.stop(); core.looker?.stop(); planner.abort(); }],
        ["외부 연락", () => agent.close()], ["초점", core.unsubFocus], ["관찰 흐름", () => { core.thoughts?.close(); core.unsubWorld(); return core.pipeline?.close(); }],
        // 노드: 새 일을 만드는 쪽(인식) → 집 상태 → 거울·폰·가전 차례(그 뒤 변화가 대시보드로 가지 않는다)
        ["노드", () => stopNodes(core)], ["눈 화면", () => feed?.close()],
        ["폰 서버", () => phoneNow?.close()], ["추적", () => core.trace?.close()], ["앱", () => appNow.close()], ["배치", () => layout?.editor.close()], ["ThinQ", () => core.link?.stop()], ["TV 중계", () => core.relay?.stop()],
        ["기록", core.unsubHistory], ["학습 세션", () => core.manual?.close()], ["사용자 FSM 판본", () => core.userFsmVersions?.close()], ["허브", () => signals.stop()],
      ];
      for (const [name, step] of steps) {
        try {
          await step();
        } catch (e) {
          log(`[경고] 집 ${twin.home.id} 닫기: ${name}을(를) 닫지 못했습니다(${(e as Error).message})`);
        }
      }
    },
  };
}

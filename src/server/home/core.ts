// 집 실행 묶음(src/server/home/)의 안쪽 공유 객체 HomeCore: 도메인별 잇기(devices·agent·phone·act·observe·say)가 함께 쓰는 상태와 집 맥락.
// startHome 한 함수가 나눠 쓰던 클로저 변수를 칸으로 둔 것이다. 조립(index.ts)이 만들어 도메인별 잇기를 옛 차례대로 부르고, 닫을 때도 이 칸을 본다.
// 칸은 그 잇기가 채우기 전에는 읽지 않는다. 말풍선 카드 speak는 say.ts가 채우기 전까지 아무것도 하지 않는다.
import { ProgressReplies, type ExecutionTracker, type Looker, type PlanHub, type loadActConfig } from "../../act/index.js";
import type { Agent, ApprovalStore, Observer, PlaceInfo, Planner, Policy } from "../../agent/index.js";
import type { BrainPlans, MakePlan, Decider, HelpRoutine, PersonLane, ThoughtFeed } from "../../brain/index.js";
import type { BrainLog, SeenEvent } from "../../contract/events.js";
import type { PendingGoal } from "../../contract/goal.js";
import type { HabitFsm } from "../../contract/habit.js";
import type { PlannedCommand } from "../../contract/phone.js";
import type { RelayLink, SignalHub, ThinqLink } from "../../devices/index.js";
import type { FloorPlan, HomePlan, PlaceNames, TwinData, loadLayout, loadScene } from "../../layout/index.js";
import { realClock, type Body, type BusNode, type Clock, type Outbox } from "../../bus/index.js";
import { HomeMachines } from "./machines.js";
import type { HomeTrace } from "./trace.js";
import type { LookClient, ObservationPipeline, PerceptionNode } from "../../observe/index.js";
import type { WorldView } from "../../contract/world.js";
import type { EyeFeed, FrameHeader, PhoneServer, StartStore, TrackEye, twinLandmarks } from "../../phone/index.js";
import type { PlaneSurface, WorldMirror, WorldNode, WorldState } from "../../world/index.js";
import type { TwinHomeApp } from "../app.js";
import type { StartedHub } from "../hubFactory.js";
import type { HomeContext } from "./index.js";
import type { EyeWalker } from "./walking.js";

/** 폰에서 말한 것은 "phone" 세션 하나로 이어진다(대시보드 대화와 따로 기억). */
export const PHONE_SESSION = "phone";
/** 폰 대화(말 요청 에이전트)가 끝난 뒤 이만큼(ms) 실행 추적이 사람을 움직이게 하지 않는다(에이전트 답을 읽는 동안). */
export const TALK_QUIET_MS = 10_000;

/** 집 하나를 띄우는 동안의 공유 상태. */
export class HomeCore {
  manual: import("../../brain/index.js").ManualLearning | null = null;
  // 가전(devices.ts)
  twin!: TwinData;
  started!: StartedHub;
  signals!: SignalHub;
  /** 기기 id → twin 기기(이름·종류). */
  specOf!: Map<string, TwinData["devices"][number]>;
  unsubHistory!: () => void;
  /** ThinQ 연결(실제 모드). 닫힌 집이면 붙이지 않는다. */
  link: ThinqLink | null = null;
  /** TV 중계 연결(실제 모드, TV_RELAY_*). 닫힌 집이면 붙이지 않는다. */
  relay: RelayLink | null = null;
  closed = false;
  // 에이전트(agent.ts)
  approvals!: ApprovalStore;
  policy!: Policy;
  layout: ReturnType<typeof loadLayout>;
  /** 들은 말을 기록·방송에 그대로 남길지(KEEP_HEARD_TEXT). */
  keepHeard = false;
  agent!: Agent;
  planner!: Planner;
  observer!: Observer;
  unsubFocus: () => void = () => {};
  // 실제 폰(phone.ts)
  phoneOn = false;
  phoneReady = false;
  speechOrder: string | null = null;
  readonly followupFeedback = new Map<string, import("../../contract/events.js").FeedbackLog>();
  readonly progress = new ProgressReplies();
  phoneOwner: Body<"/phone/owner">["owner"] = null;
  claimStamp = 0;
  phoneClaims = new Map<string, Body<"/phone/claim">["kind"]>();
  feed: EyeFeed | undefined;
  eyeHeightM = 0;
  /** 방·벽(scene.json, 없거나 깨졌으면 빈 목록). */
  plan!: HomePlan;
  startStore: StartStore | undefined;
  /** 지금 배치의 물건 기준점(폰 위치 맞추기). */
  landmarksNow!: () => ReturnType<typeof twinLandmarks>;
  /** 엔진 프레임 헤더(찍은 순간 AR 자세·투영): 감지가 끝나면 기준점 상자와 함께 폰 위치 맞추기로 넘긴다. */
  localizer: import("../../localize/index.js").PhotoLocalizer|null = null;
  engineHeaders = new WeakMap<Buffer, FrameHeader>();
  phone: PhoneServer | undefined;
  phoneUrls: string[] = [];
  phonePort: number | undefined;
  // 계획·판단·실행(act.ts)
  scene!: ReturnType<typeof loadScene>;
  /** 자리 지도 판본: 설정 화면에서 자리 지도를 저장할 때마다 1 오른다(걷기 길 자료 캐시 키, walking.ts). */
  stationsRevision = 0;
  /** 설정 화면에서 저장한 자리 지도(대기 자리·가구 앞자리)를 지금 장면에 넣고 판본을 올린다. */
  setStations(map: NonNullable<ReturnType<typeof loadScene>>["stations"]): void {
    if (!this.scene) return;
    this.scene.stations = map;
    this.stationsRevision++;
  }
  floorPlan!: FloorPlan;
  placeNames!: PlaceNames;
  places!: () => PlaceInfo[];
  plans!: PlanHub;
  act!: ReturnType<typeof loadActConfig>;
  thoughts: ThoughtFeed | null = null;
  decider: Decider | null = null;
  beer?: import("./beer.js").HomeBeer;
  /** 컵 사건 어댑터(식탁 관찰 자리가 있는 집, src/server/home/cup.ts). */
  cup?: import("./cup.js").HomeCup;
  tracker: ExecutionTracker | null = null;
  looker: Looker | null = null;
  /** 실제 폰 대화(말 요청 에이전트) 사용: 처리 중인 말 수와 마지막으로 끝난 시각. 실행 추적이 끼어들지 않게 본다(act.ts talking). */
  talk = { inflight: 0, at: Number.NEGATIVE_INFINITY };
  // 관찰 흐름·World State(observe.ts)
  surfaces!: () => PlaneSurface[];
  /** 그날 기억에 화살표가 든 도움 습관(observe.ts가 단다). 판단이 습관 화살표를 그 시각 창 안에서만 행동으로 낸다. */
  routines: () => HelpRoutine[] = () => [];
  /** help 줄을 새로 쓴 뒤 부른다(도움 습관을 기록 작업 스레드에서 다시 읽는다). */
  routinesChanged = () => {};
  world: WorldState | null = null;
  pipeline: ObservationPipeline | null = null;
  // 노드(src/bus): 집 세대, 인식·집 상태·거울(act)·폰·가전 노드
  epoch!: { boot: string; home: string };
  looks: LookClient | null = null;
  perception: PerceptionNode | null = null;
  worldNode: WorldNode | null = null;
  goalMirror: WorldMirror | null = null;
  goalPlans: BrainPlans | null = null;
  goalPulse: number | null = null;
  roomWatch?: import("../../goal/index.js").RoomWatch;
  /** 도움 습관 방문(목표 노드). 하루 마치기가 결과를 기다리는 방문이 있는지 본다. */
  habitWatch?: import("../../goal/index.js").HabitWatch;
  /** 하루 마치기 중(판단·습관 방문을 멈춘다). */
  finishing = false;
  tvWatch?: import("../../goal/index.js").TvWatch;
  picturedViewer?: import("../../goal/index.js").GoalNode["picturedViewer"];
  tvPower?: import("./tv-power-wire.js").TvPowerWire;
  tvPowerActor?: (device: string) => "resident" | "unknown";
  manualTv?: import("./manual-tv.js").ManualTv;
  goalFacts: import("../../goal/index.js").TriggerFacts | null = null;
  checkingVisit: (import("../../goal/index.js").CheckingVisit & {cup:string;surface:string}) | null = null;
  managerNode: BusNode | null = null;
  brainMirror: WorldMirror | null = null;
  /** 사용자 FSM 판단 노드(src/brain/userfsm/node.ts). World가 있을 때만. */
  userFsmNode: Awaited<ReturnType<typeof import("../../brain/index.js").startUserFsmNode>> | null = null;
  /** 판단 노드가 쓰는 사용자 FSM(판본 저장이 바꾼다). 처음은 빈 FSM이다(src/brain/userfsm/night.ts). */
  userFsm: import("../../brain/index.js").UserFsm = { states: [] };
  /** 사용자 FSM 판본 DB(그날 판단 기록·밤마다 판본, src/server/home/userfsm.ts). */
  userFsmVersions: import("../../brain/index.js").UserFsmVersions | null = null;
  /** 사용자 FSM 행동 → 실행(src/brain/userfsm/exec.ts). */
  userFsmAct: import("../../brain/index.js").UserFsmAct | null = null;
  /** 사용자 FSM이 마지막으로 낸 TV 끄기 요청(실행이 허락할 때 본다). */
  userFsmTv: { id: string; target: string; until: number } | null = null;
  brainPlans: BrainPlans | null = null;
  brainStatus: Body<"/act/status"> | null = null;
  makePlan!: MakePlan;
  invalidateMemory = () => {};
  mirror: WorldMirror | null = null;
  phoneNode: BusNode | null = null;
  machineRecorder: BusNode | null = null;
  readonly machines = new HomeMachines();
  trace: HomeTrace | undefined;
  /** 선호 기록이 필요한 답은 기록 DB 커밋 뒤에 풀리는 Promise다. */
  resumeProactive?: (text: string, originId: string) => string | null | Promise<string>;
  captureProactiveRequest?: () => ((action: string) => void) | undefined;
  devicesNode: BusNode | null = null;
  /** 노드가 내는 입력의 차례대로 보내기 줄(실패하면 같은 봉투로 다시, 닫기 전 비운다): 실행 추적(거울 노드)·폰·가전. */
  out: { act?: Outbox; brain?: Outbox; goal?: Outbox; manager?: Outbox; phone?: Outbox; devices?: Outbox } = {};
  unsubWorld: () => void = () => {};
  decideTimer: NodeJS.Timeout | undefined;
  // 말풍선 카드(say.ts): 실제 폰에 낸 지금 명령, 마지막 판단·물체 모양, 보낸 글, 가까이 보기·반성·외부 연락 결과
  speak: () => void = () => {};
  command: PlannedCommand | null = null;
  lastDecision: BrainLog | null = null;
  lastSeen: SeenEvent | null = null;
  /** 마지막 폰 눈과 받은 시각, 그때 AR → 평면 변환이 있었는지(폰 보정 기록, src/phone/sync/track.ts). */
  lastEye: TrackEye | null = null;
  /** 폰 눈 걷기 격자 맞춤(walking.ts eyeWalkerOf가 처음 부를 때 만든다). */
  eyeWalk: EyeWalker | null = null;
  statusSent: string | null = null;
  actStatus: Body<"/act/status"> | null = null;
  said: string | null = null;
  /** 마지막 미리 세운 목표(src/goal/watch.ts, 접속한 대시보드에 다시 보낸다). */
  goal: PendingGoal | null = null;
  /** 마지막으로 보낸 습관 FSM 그림 자료(src/brain/habit.ts, 접속한 대시보드에 다시 보낸다). 판단 전이면 null. */
  habit: HabitFsm | null = null;
  /** 시간 줄 사람 줄 자료(src/brain/person.ts): 판단·World State로 정한 지금 사람 상태(접속한 대시보드에 마지막 것을 다시 보낸다). */
  person: PersonLane | null = null;
  lookSay: { place: string; atMs: number } | null = null;
  reflected: { atMs: number; learned: number; active: number } | null = null;
  serviceSaid: { text: string; atMs: number } | null = null;
  /** 마지막 도움 기록 글과 그 시각(메시지 상자, src/act/help-record.ts). */
  helpSaid: { text: string; atMs: number } | null = null;
  // 앱(index.ts)
  app: TwinHomeApp | undefined;

  constructor(readonly ctx: HomeContext) {}

  /** 지금 시각(시험 시계가 있으면 그 시계). */
  nowMs(): number {
    return this.ctx.clock?.now() ?? this.ctx.brain?.clock?.now() ?? Date.now();
  }

  /** 집 노드는 재생에서 주입한 공통 시계 또는 실제 시계로 돈다. */
  busClock(): Clock {
    return this.ctx.clock ?? { now: () => this.nowMs(), every: realClock.every, after: realClock.after };
  }

  /** 집 상태 보기: 거울이 받은 가장 새 /world/state(관찰 흐름이 없거나 아직 못 받았으면 null). */
  view(): WorldView | null {
    return this.mirror?.view() ?? null;
  }
}

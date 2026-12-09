import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DeviceView, EyeEvent, RobotDestinationView, ServerMessage } from "../../../src/contract/events.ts";
import type { PlanView, XZ } from "../../../src/contract/plan.ts";
import { STEP_LABEL } from "../../../src/act/labels";
import type { DayView } from "../../../src/contract/reflection.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { BubbleLayer } from "./bubbles/BubbleLayer";
import { checkList, type ChecksState } from "./checks/checks";
import { useChecks } from "./checks/use-checks";
import { useDevices } from "../lib/use-devices";
import { useEvents } from "../lib/use-events";
import { useHealth } from "../lib/use-health";
import { TwinStage, useAnchors, type TwinEngine, type OrthoCamera, LiveQueue, attachLive, BAKE_VIEWS, mapProjection, scaleMapCamera, Twin3D, useLayoutBox, planToPixel,
  CLOID_WORK_DRAW_SECONDS, liveCloidMotion } from "../twin";
import { useViewer } from "../lib/twin-viewer";
import { REFLECT_ZOOM, still, wholeOf, wideCamera, type Camera } from "./camera";
import { currentStep, isOpen, stepIndex } from "./data";
import { systemState } from "./system-state";
import { useEvidencePins, type RecordedLayout } from "./RecordedHome";
import { ACTIVITY_CAMERA_MS, activityFurniture, cameraForActivity } from "./activity-camera";
import { cloidWay, type CloidWay } from "./cloid-walk";
import type { SessionController } from "./ManualSessionPane";
import type { Zone } from "../../../src/contract/stations.ts";
import { lastWhere } from "./manual-timeline";
import { useManualSession } from "./use-manual-session";
import { liveResidentMessage, liveResidentEvidence, withLiveDeliveries, type ResidentFrame } from "./recorded-twin-evidence";
import { goalOf, type GoalNow } from "./goal";
import { DashboardScreen } from "./DashboardScreen";
import { roomSetsOf, twinFrame } from "./frame";
import { evidenceSurface, homeIndexOf, roomShape, type HomeIndex } from "./home";
import { hubOf, useMobileUrl } from "../lib/hub";
import type { PageLayout } from "./layout";
import { MapOverlay } from "./MapOverlay";
import { markTone, type MarkTone } from "./trace-marks";
import { rowsFromRelations, sceneChanges } from "./scene-graph";
import { REFLECT_CAMERA_MS, useReducedMotionNow } from "./motion";
import type { PhoneSlot } from "./PhonePane";
import { useDash } from "./use-dash";
import { usePhoneCommand } from "./use-phone-command";
import { api } from "../lib/api";
import { selectedReplay } from "../lib/replay-source";
import { TwinControls } from "./ReplayControls";
import { Button } from "../components/ui/button";
import { useLivePovGaze } from "./use-live-pov-gaze";
import { TwinRoute } from "./TwinRoute";
import { TwinChanges } from "./TwinChanges";
import { liveTwinSignals, TWIN_SIGNAL_DWELL_MS } from "./twin-signals";
import { liveTvScreen } from "./twin-tv-screen";
import { liveRoute } from "./route-arrow";
import { graphOf, type ReflectionMoment, type ReflectionPlace } from "./reflection";
import { useReflectionView } from "./use-reflection";
import type { LeaveCompare } from "../../../src/contract/leave.ts";
import type { CompareDays } from "./SettingsDialog";

/** 시청 전원 가전 종류(src/devices/kinds.ts HOUSEHOLD_KINDS.viewerPower): 반성 TV 습관 표시 자리. */
const HOUSEHOLD_TV = "tv";

interface InstalledReplay { id: string; title: string; home: string; film: string }

function useReplayLinks(home: string | null, epoch: number) {
  const [installed, setInstalled] = useState<InstalledReplay[]>([]);
  const selected = selectedReplay();
  useEffect(() => {
    if (!home || selected) return;
    let current = true;
    api<{replays: InstalledReplay[]}>("/api/replays").then(result => {
      if (current) setInstalled(result.ok && Array.isArray(result.json?.replays) ? result.json.replays : []);
    }, () => { if (current) setInstalled([]); });
    return () => { current = false; };
  }, [home, epoch, selected]);
  if (selected) return [{href: "/", label: "실시간으로 돌아가기"}];
  return installed.filter(take => take.home === home).map(take => ({
    href: "/?" + new URLSearchParams({replay: take.id, film: take.film}),
    label: take.title + " 재생",
  }));
}

declare global {
  interface Window { __twin3d?: { engine: TwinEngine | null; ready: boolean } }
}

/** 트윈 위에 얹힌 것: 말풍선이 덮지 않을 자리. */
const AVOID = "[data-mascot], [data-phone]";

/** 확인 목록만 말풍선으로. 두뇌 줄은 장면의 식탁(dining_table)에 붙는다. 자리는 확인한 것만 센다. 말풍선은 트윈 위에 얹힌 것(AVOID)을 비킨다. */
function Overlay({ devices, checks, focusId }: { devices: ReturnType<typeof useDevices>["devices"]; checks: ChecksState; focusId: string | null }) {
  const v = useViewer();
  const table = useMemo(() => v?.objects().find((o) => o.type === "dining_table") ?? null, [v]);
  const list = useMemo(() => checkList(checks, table ? { id: table.id } : null), [checks, table]);
  const objects = useMemo(() => new Map<string, string>(table ? [[table.id, table.name ?? "식탁"]] : []), [table]);
  const points = useAnchors(list.map((c) => c.deviceId ?? c.objectId!));
  return <BubbleLayer checks={list} devices={devices} objects={objects} points={points} focusId={focusId} avoid={AVOID} />;
}

/** 3D 트윈을 다 불러왔으면 알린다. */
function MapReady({ onReady }: { onReady: (ready: boolean) => void }) {
  const v = useViewer();
  useEffect(() => { onReady(v !== null); }, [v, onReady]);
  return null;
}

/** 트윈 칸 종류: 구운 보기가 있는 집이고 /twin/bake/manifest.json이 있으면 three.js("three"), 아니면 iframe 뷰어. 집을 아직 모르면 null. */
function useTwinKind(homeId: string | null, known: boolean): "three" | "iframe" | null {
  const [kind, setKind] = useState<"three" | "iframe" | null>(null);
  useEffect(() => {
    if (!known) return;
    if (!homeId || !BAKE_VIEWS[homeId]) { setKind("iframe"); return; }
    let live = true;
    fetch("/twin/bake/manifest.json", { method: "HEAD" })
      .then((r) => { if (live) setKind(r.ok ? "three" : "iframe"); }, () => { if (live) setKind("iframe"); });
    return () => { live = false; };
  }, [homeId, known]);
  return kind;
}

interface HomeData { index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; names: Map<string, string>; way: CloidWay | null; dock: XZ | null }
const planView: OrthoCamera = {target:[0,0,0],azimuth:90,elevation:90,orthoScale:20,shiftX:0,shiftY:0,width:1200,height:960};
type SceneJson = Parameters<typeof homeIndexOf>[0] & {stations?: {zones?:Zone[]}; dock?: [number, number, number]};

/** 구운 트윈 집의 평면 색인(/api/scene), 식탁·싱크대 id, 물건 이름. 집을 모르거나 장면을 받지 못하면 null. */
function useHomeData(home: string | null): HomeData | null {
  const [data, setData] = useState<HomeData | null>(null);
  useEffect(() => {
    setData(null);
    if (!home) return;
    const cam = BAKE_VIEWS[home] ?? planView;
    let live = true;
    fetch("/api/scene")
      .then(async (r) => (r.ok ? ((await r.json()) as { scene?: SceneJson }).scene ?? null : null))
      .then((scene) => {
        if (!live || !scene?.plan || !Array.isArray(scene.objects)) return;
        const index = homeIndexOf(scene, cam);
        const idOf = (type: string) => { const o = (scene.objects as { id?: unknown; type?: unknown }[]).find((x) => x.type === type); return typeof o?.id === "string" ? o.id : null; };
        const tableId = idOf("dining_table"), sinkId = idOf("sink_counter");
        // 녹화 재생 클로이드 걷기 길(cloid-walk.ts). 격자를 만들 수 없는 장면이면 클로이드는 시작 자리에만 있다
        let way: CloidWay | null = null;
        try {
          way = cloidWay(scene as unknown as Parameters<typeof cloidWay>[0], { table: tableId, sink: sinkId }, (id) => index.roomOf(id), (id) => index.objects.get(id)?.position ?? null);
        } catch (e) { console.warn("[dashboard] 클로이드 걷기 길을 만들지 못했어요", e); }
        setData({ index, dock:scene.dock ? [scene.dock[0],scene.dock[2]] : null, zones:scene.stations?.zones ?? [], projection:cam, tableId, sinkId, names: new Map([...index.objects].map(([id, o]) => [id, o.name])), way });
      }, () => {});
    return () => { live = false; };
  }, [home]);
  return data;
}

/**
 * 구운 3D 트윈(TwinStage와 같은 틀): 캔버스와 그 위 표시 판(MapOverlay: 경로·목적지·확인한 것·어둡게 한 방·말풍선).
 * 계획·맞춘 눈은 대시보드 자료(data.ts)의 것이다. 클로이드(맞춘 눈)는 엔진 장면의 보는 방향 시야각 부채꼴이다(engine.setEye).
 * 작은 지도는 지금 단계·사람·맞춘 폰 주변을 확대한다.
 * 지금 그린 트레이스 표시(줄 id와 색)는 onTwin으로 알린다(트레이스 칸이 같은 색 점을 붙인다).
 * 바뀌면 ACTIVITY_CAMERA_MS 동안 옮긴다(움직임 줄이기면 바로). 종류를 정하기 전(home null)에는 캔버스 없이 틀만.
 * 엔진이 뜨고 버려질 때 onEngine, 첫 그림을 그리면 onReady.
 */
function BakedStage({ home, homeData, layout, trace, plans, plan, destination, eye, connected, residentFrame, goal, checks, devices, onEngine: toLive, onReady: toReady, onTwin, moment, momentRooms, manual, recordedLayout, navigation }: {
  navigation?: ReactNode;
  residentFrame: ResidentFrame | null;
  manual?: SessionController; recordedLayout?: RecordedLayout;
  home: string | null;
  homeData: HomeData | null;
  /** 받은 트레이스 줄: 트윈은 가장 최근 활동의 줄을 그 자리에 그린다(trace-marks.ts). */
  trace: readonly TraceRow[];
  /** 트레이스 줄의 계획 id로 자리를 찾을 계획(미리 만든 계획·최근 계획). */
  plans: readonly (PlanView | null | undefined)[];
  layout: PageLayout;
  plan: PlanView | null;
  destination: RobotDestinationView | null;
  eye: EyeEvent | null;
  connected: boolean;
  /** 미리 세운 목표(goal.ts): 선 동안 치울 물건 위 빨간 고리. */
  goal: GoalNow | null;
  checks: ChecksState;
  devices: Map<string, DeviceView>;
  onEngine: (engine: TwinEngine | null) => void;
  onReady: () => void;
  onTwin: (marks: ReadonlyMap<string, MarkTone>) => void;
  /** 밤 반성 단계 순간(use-reflection.ts): 있으면 그 순간의 맞출 곳·밝힐 방·표시만 그리고 계획·눈·목표는 그리지 않는다. */
  moment: ReflectionMoment | null;
  /** 반성 순간들의 밝힐 방 묶음(어둡게 한 층을 미리 만든다). */
  momentRooms: string[][];
}) {
  const box = useRef<HTMLElement>(null);
  const size = useLayoutBox(box);
  const v = home ? BAKE_VIEWS[home] : undefined;
  const [engine, setEngine] = useState<TwinEngine | null>(null);
  const measured = connected && eye?.tracking === "ok" && !eye.estimated && Array.isArray(eye.position) &&
    [eye.position[0],eye.position[1],eye.height_m,eye.yaw_deg,eye.pitch_deg].every(Number.isFinite) ? eye : null;
  const displayEye = useLivePovGaze(home, measured, !moment);
  // 트윈 말풍선은 에이전트가 다룬 가전만(두뇌 「지켜봄」·「확인」 말풍선은 그리지 않는다)
  const list = checks.turn;
  // 말풍선·이름표가 비킬 클로이드 자리는 부채꼴을 그리는 자리(방 안·벽에서 떨어진 자리)다. 엔진에는 받은 눈을 그대로 넣는다
  const drawn = displayEye ?? eye;
  // 집 전체(모든 방)는 가장 먼 보기다
  const whole = useMemo(() => homeData ? wholeOf(homeData.index.shapes) : null, [homeData]);
  const furniture = useMemo(() => v && homeData ? activityFurniture(v, homeData.index, engine) : null, [v, homeData, engine]);
  const [expiryTick, setExpiryTick] = useState(0);
  // 소켓으로 받은 관찰에, 세션 전달 기록에만 실리는 기기 명령과 컵 비움 판단을 더한다
  const liveRows = manual?.live ? manual.through : undefined;
  const observed = useMemo(() => residentFrame && liveRows ? withLiveDeliveries(residentFrame,liveRows,Date.now()) : residentFrame,
    [residentFrame,liveRows]);
  const evidence = useMemo(() => observed && homeData && !moment
    ? liveResidentEvidence(observed,homeData.index,homeData.zones,Date.now()) : null,
    [observed,homeData,moment,expiryTick]);
  const expires = evidence?.expiresAt;
  useEffect(() => {
    if (expires == null) return;
    const timer = setTimeout(() => setExpiryTick(n => n + 1),Math.max(0,expires-Date.now()));
    return () => clearTimeout(timer);
  },[expires]);
  const realPlan = plan && !plan.dryRun && plan.origin !== "mock" ? plan : null;
  const activePlan = realPlan?.status === "running" ? realPlan : null;
  const step = activePlan?.steps.find(step => step.status === "active");
  const position = drawn && !drawn.estimated ? drawn.position : null;
  const reachablePlan = activePlan ?? (realPlan?.status === "done" ? realPlan : null);
  const arrived = reachablePlan && lastWhere(reachablePlan.steps, step => step.kind === "move" && step.status === "done");
  const end = arrived && reachablePlan?.legs.find(leg => leg.stepId === arrived.id)?.end;
  const stop = typeof end === "number" ? reachablePlan?.path[end] : null;
  const surface = arrived && arrived.target?.objectId;
  const workspace = surface && (surface === homeData?.tableId || surface === homeData?.sinkId) &&
    position && stop && Math.hypot(position[0] - stop[0], position[1] - stop[1]) <= 1.2 ? surface : null;
  const device = step?.kind === "device" ? step.target?.deviceId : null;
  const television = device && homeData?.index.objects.get(device)?.type === "tv" ? device : null;
  const actionFocus = step?.label === STEP_LABEL.pickCup ? homeData?.tableId
    : step?.label === STEP_LABEL.placeCup ? homeData?.sinkId : television ?? workspace;
  const focus = destination ? destination.id ?? null : actionFocus ?? evidence?.activity?.id ?? null;
  const route: XZ[] = destination ? liveRoute(destination,activePlan) : [];
  if (destination && !route.length) route.push([destination.position[0],destination.position[2]]);
  const resident = evidence?.person ?? evidence?.resident?.floor ??
    (evidence?.resident && homeData?.index.objects.get(evidence.resident.id)?.position);
  const want = !v || size.width <= 0 || size.height <= 0 ? null
    : moment ? scaleMapCamera(v, wideCamera(v, size, moment.focus, layout.camPad, whole, REFLECT_ZOOM.maxZoom, REFLECT_ZOOM.maxScale))
      : cameraForActivity({view:v, box:size, furniture, focus, route, resident, robot:position,
        robotWorking:!!activePlan && !!actionFocus});
  const last = useRef<Camera | null>(null);
  const cam = want && last.current && still(last.current, want) ? last.current : want;
  const cut = cam && last.current && (cam.azimuth !== last.current.azimuth || cam.elevation !== last.current.elevation);
  useLayoutEffect(() => { last.current = cam; });
  const moveMs = useReducedMotionNow() || cut ? 0 : moment ? REFLECT_CAMERA_MS : ACTIVITY_CAMERA_MS;
  const projection = useMemo(() => v && cam ? mapProjection(v,cam) : v,[v,cam?.azimuth,cam?.elevation]);
  const shapes = useMemo(() => homeData && projection && projection !== v
    ? homeData.index.rooms.map(room => roomShape(room,projection))
    : homeData?.index.shapes ?? [],[homeData,projection,v]);
  const televisions = useMemo(() => new Set([...homeData?.index.objects ?? []].filter(([,object]) => object.type === "tv").map(([id]) => id)), [homeData]);
  useLayoutEffect(() => {
    if (!engine || !homeData) return;
    for (const id of televisions) {
      const power = connected ? liveTvScreen(id,homeData.index,observed?.televisionPower,observed?.televisionSight) : null;
      if (engine.states.setDisplayPower(id,power)) engine.requestRender();
    }
  }, [engine,homeData,televisions,connected,observed?.televisionPower,observed?.televisionSight]);
  useLayoutEffect(() => () => {
    if (!engine) return;
    for (const id of televisions) if (engine.states.setDisplayPower(id,null)) engine.requestRender();
  }, [engine,televisions]);
  const signals = useMemo(() => !moment && connected
    ? liveTwinSignals(observed?.televisionPower,trace,televisions,Date.now(),observed?.commands) : [],
    [moment,connected,observed?.televisionPower,observed?.commands,trace,televisions,expiryTick]);

  const frame = useMemo(() => {
    if (!projection || !homeData) return null;
    const anchor = (id: string) => engine?.anchor(id, evidenceSurface(homeData.index.objects.get(id)?.type)) ?? null;
    // 밤 반성 순간: 계획·눈·목표·트레이스 없이 그 순간의 밝힐 방과 표시만
    if (moment) return { ...twinFrame({ plan: null, eye: null, checks: [], anchor, home: homeData.index, cam: projection, world: null, goal: null, trace: [], plans: [] }), rooms: moment.rooms, trace: moment.marks };
    const activePower = new Set(signals.filter(signal => signal.kind === "power").map(signal => signal.device));
    const twinTrace = trace.filter(row => {
      const id = row.refs.object_id;
      return !id || !(row.event === "remote_sent" && televisions.has(id) || row.event === "device" && activePower.has(id));
    });
    return twinFrame({ plan, eye: drawn, checks: list, anchor, home: homeData.index, cam: projection, world: checks.world ?? null, goal, trace:twinTrace, plans });
  }, [projection, homeData, plan, drawn, list, engine, checks.world, goal, trace, plans, moment, signals, televisions]);
  const roomSets = useMemo(() => (moment ? momentRooms : frame?.plan && homeData ? roomSetsOf(frame.plan, homeData.index) : []), [moment, momentRooms, frame?.plan, homeData]);
  const drawnRows = useMemo(() => new Map((frame?.trace ?? []).map((m) => [m.rowId, markTone(m)] as const)), [frame?.trace]);
  useEffect(() => { onTwin(drawnRows); }, [drawnRows, onTwin]);
  // 얹은 것(말풍선 카드·마스코트·미니맵·생각 말풍선) 자리(트윈 칸 px)
  const blocked = useMemo(() => layout.blocked.map((r) => ({
    x0: r.left - layout.twin.left, y0: r.top - layout.twin.top, x1: r.left + r.width - layout.twin.left, y1: r.top + r.height - layout.twin.top,
  })), [layout]);
  const diagnostics = useMemo(() => {
    const mode = new URLSearchParams(location.search).get("debug");
    return mode === "" || mode === "1";
  }, []);
  // 맞춘 눈은 시야각 부채꼴로(엔진이 뜬 뒤에도 마지막 눈을 넣는다). 밤 반성 동안은 부채꼴을 그리지 않는다
  // 일하는 단계(컵 집기·놓기)면 녹화 재생과 같은 일하는 동작을 그 단계가 시작한 때부터 재생한다
  const robot = moment ? undefined : observed?.robot;
  useEffect(() => {
    if (!engine) return;
    const shown = moment ? null : displayEye ?? (measured ? null : eye);
    const draw = () => {
      const motion = liveCloidMotion(robot, Date.now());
      engine.setEye(shown, motion, !!displayEye);
      return motion !== null && motion.seconds < CLOID_WORK_DRAW_SECONDS;
    };
    if (!draw()) return;
    let frame = requestAnimationFrame(function next() { if (draw()) frame = requestAnimationFrame(next); });
    return () => cancelAnimationFrame(frame);
  }, [engine, eye, moment, measured, displayEye, robot]);
  const onEngine = useCallback((e: TwinEngine | null) => {
    setEngine(e);
    toLive(e);
    if (diagnostics) window.__twin3d = { engine: e, ready: false };
  }, [diagnostics, toLive]);
  const onReady = useCallback(() => {
    if (diagnostics && window.__twin3d) window.__twin3d.ready = true;
    toReady();
  }, [diagnostics, toReady]);
  const pins = useEvidencePins(manual?.live ? manual.space?.entities : undefined, recordedLayout, cam, size, engine, true);
  const changes = useMemo(() => !moment && connected && observed?.graph
    ? sceneChanges([observed.graph.scene, observed.graph.closer], Date.now()) : [], [moment,connected,observed?.graph,expiryTick]);
  const changeTimes = changes.map(change => change.expiresAt).concat(signals.map(signal => signal.at + TWIN_SIGNAL_DWELL_MS));
  const changeExpires = changeTimes.length ? Math.min(...changeTimes) : null;
  useEffect(() => {
    if (changeExpires === null) return;
    const timer = setTimeout(() => setExpiryTick(n => n + 1), Math.max(0,changeExpires-Date.now()));
    return () => clearTimeout(timer);
  }, [changeExpires]);
  const remainingRoute = useMemo(() => !moment && connected && destination ? liveRoute(destination, plan, measured?.position) : [],
    [moment,connected,destination,plan,measured?.position]);
  return (
    <section ref={box} className="absolute inset-0" aria-label="3D 트윈">
      {home && cam && <Twin3D key={home} home={home} box={size} view={cam} evidence={evidence}
        showActivitySeat={!!evidence?.activity?.withResident} animateResident={moveMs > 0} moveMs={moveMs} onEngine={onEngine} onReady={onReady} />}
      {v && cam && frame && homeData && (
        <MapOverlay
          frame={frame} checks={list} shapes={shapes} roomSets={roomSets} image={v} size={size} cam={cam} engine={engine}
          devices={devices} objects={homeData.names} pins={pins} moveMs={moveMs} blocked={blocked} avoid={AVOID}
          foregroundRoute={remainingRoute.length > 1}
        />
      )}
      {destination && remainingRoute.length > 1 && v && cam &&
        <TwinRoute route={remainingRoute} label={destination.label} projection={v} cam={cam} box={size} engine={engine}/>}
      {engine && homeData && <TwinChanges changes={changes} signals={signals} engine={engine} evidence={evidence} home={homeData.index} box={size}
        view={cam} moveMs={moveMs}/>}
      <TwinControls>{!diagnostics && !moment && navigation}</TwinControls>
    </section>
  );
}

/**
 * 대시보드: 서버에서 받은 것(health·/events·기기·확인 목록·대시보드 자료)을 화면 틀(DashboardScreen)에 넘긴다.
 * 대시보드 자료(data.ts): 열린 계획의 단계 번호·진행도, 마스코트 방향(열린 계획이면 트윈), 말풍선 카드 말, 생각 말풍선(마지막 유효 판단이 고른 행동과 그 생각·FSM 상태, 대기면 없음), 클로이드 자리를 아는가.
 * 트윈 칸 지도 자리: 한양목련처럼 구운 3D가 있는 집은 three.js 캔버스(클로이드 부채꼴 포함)와 그 위 계획 경로·확인한 것·어둡게 한 방(BakedStage),
 * 다른 집은 iframe 뷰어(TwinStage)와 그 위 확인 목록 말풍선.
 * 구운 트윈의 가전 상태·배치는 같은 소켓 메시지로 바꾸고, 엔진이 뜨기 전에 온 메시지는 모아 두었다가 엔진이 뜨면 넣는다.
 * 대시보드 폰 칸은 폰 서버가 켜져 있으면 실시간 영상, 아니면 연결 QR이다. health 전에는 빈 칸이다.
 * 대시보드에는 입력이 없다: 요청은 폰에서 음성으로 온다. 설정에서 집을 바꾸면 다시 불러온다.
 */
export function Dashboard() {
  const { devices, apply } = useDevices();
  // 서버에 다시 붙을 때(hello)마다 health를 다시 받는다: 서버를 다른 설정(기록 시간대 등)으로 다시 띄웠을 수 있다
  const [hellos, setHellos] = useState(0);
  const [residentFrame, setResidentFrame] = useState<ResidentFrame>({});
  const [destination, setDestination] = useState<RobotDestinationView | null>(null);
  const sceneRows = useMemo(() => rowsFromRelations(residentFrame.scene?.relations, residentFrame.previousScene?.relations), [residentFrame.scene, residentFrame.previousScene?.relations]);
  const film = useMemo(() => new URLSearchParams(location.search).get("film"), []);
  const televisions = [...devices.values()].filter(device => device.kind === HOUSEHOLD_TV);
  const tvId = televisions.length === 1 ? televisions[0]!.id : null;
  const manual = useManualSession(hellos, film, tvId);
  const health = useHealth(hellos);
  const { checks, onMessage: toChecks } = useChecks();
  const { dash, seen, onMessage: toDash } = useDash();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [awaitingHello, setAwaitingHello] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [bakedReady, setBakedReady] = useState(false);
  // 지금 트윈에 그린 트레이스 줄(id → 색). 같은 내용이면 바꾸지 않는다
  const [onTwin, setOnTwin] = useState<ReadonlyMap<string, MarkTone>>(() => new Map());
  const onTwinMarks = useCallback((marks: ReadonlyMap<string, MarkTone>) => setOnTwin((old) => {
    const same = old.size === marks.size && [...marks].every(([id, tone]) => old.get(id) === tone);
    return same ? old : marks;
  }), []);
  const homeId = health?.home?.id ?? null;
  const replayLinks = useReplayLinks(homeId, hellos);
  const replayNavigation = manual.exportTime === undefined && replayLinks.length > 0
    ? <nav aria-label="저장된 재생" className="flex flex-wrap gap-2">
        {replayLinks.map(link => <Button key={link.href} asChild size="sm" variant="outline"><a href={link.href}>{link.label}</a></Button>)}
      </nav> : null;
  const homeData = useHomeData(homeId);
  const { command, onMessage: toPhone, onDelay: onPhoneDelay, reset: clearPhone } = usePhoneCommand();
  const live = useRef<ReturnType<typeof attachLive> | null>(null);
  const queue = useRef(new LiveQueue());
  const kindRef = useRef<"three" | "iframe" | null>(null);
  const onMessage = useCallback((m: ServerMessage) => {
    if (m.type === "hello" && homeId && m.home && m.home !== homeId) {
      location.reload(); // 설정에서 집을 바꿨다
      return;
    }
    if (m.type === "robot_destination") setDestination(m.destination);
    if (m.type === "hello") {
      setDestination(null);
      setHellos((n) => n + 1);
      setAwaitingHello(false);
    }
    apply(m);
    if (m.type === "hello" || m.type === "state" || m.type === "world" || m.type === "robot" || (m.type === "brain" && m.event.type === "observe")) {
      setResidentFrame(current => liveResidentMessage(current, m));
    }
    toChecks(m);
    toDash(m);
    toPhone(m);
    if (m.type === "agent" && m.event === "action" && m.action.deviceId) setFocusId(m.action.deviceId);
    if (live.current) live.current.handle(m);
    else if (kindRef.current !== "iframe") queue.current.push(m);
  }, [apply, toChecks, toDash, toPhone, homeId]);
  const onConnection = useCallback((open: boolean) => {
    setConnected(open);
    if (!open) {
      setDestination(null);
      setResidentFrame({});
      setAwaitingHello(true);
      clearPhone();
    }
  }, [clearPhone]);
  useEvents(onMessage, onConnection);
  const kind = useTwinKind(homeId, health !== null);
  kindRef.current = kind;
  // 트윈이 없는 집은 기다리지 않는다
  const mapReady = (kind === "iframe" ? viewerReady : kind === "three" && bakedReady) || health?.twin === false;
  useEffect(() => { if (kind === "iframe") queue.current.drain(); }, [kind]);
  const [engineNow, setEngineNow] = useState<TwinEngine | null>(null);
  const onEngine = useCallback((engine: TwinEngine | null) => {
    live.current?.dispose();
    live.current = null;
    setEngineNow(engine);
    if (!engine) { setBakedReady(false); return; }
    const l = attachLive(engine);
    live.current = l;
    for (const m of queue.current.drain()) l.handle(m);
  }, []);
  const onBakedReady = useCallback(() => setBakedReady(true), []);
  const mobileUrl = useMobileUrl(hellos);
  const hub = useMemo(() => hubOf(health, connected, mobileUrl), [health, connected, mobileUrl]);
  const phone: PhoneSlot = health?.eye ? { kind: "live", url: hub.phoneUrl } : health || hub.phoneUrl ? { kind: "qr", url: hub.phoneUrl } : { kind: "none" };
  const recordedLayout = manual.latest && homeId && homeData ? {home:homeId,index:homeData.index,zones:homeData.zones,projection:homeData.projection,
    tableId:homeData.tableId,sinkId:homeData.sinkId,tvId,baked:kind === "three",source:manual.space?.source,way:homeData.way} : undefined;
  // 하루 마치기: 응답은 반성이 끝나야 온다. 진행은 day 메시지로 보인다. closing을 못 받고 실패하면(반성 전에 막힘) 설정 창을 다시 연다
  const [finish, setFinish] = useState({ failed: false, reopen: 0 });
  const sawClosing = useRef(false);
  useEffect(() => { if (dash.day?.closing) sawClosing.current = true; }, [dash.day?.closing]);
  const onFinishDay = useCallback((d: string) => {
    sawClosing.current = false;
    setFinish((f) => ({ ...f, failed: false }));
    const done = (ok: boolean) => setFinish((f) => ({ failed: !ok, reopen: !ok && !sawClosing.current ? f.reopen + 1 : f.reopen }));
    // 막힘(409)은 화면의 오늘이 서버와 다를 수 있다(켜 둔 채 자정이 지남): 서버의 날짜를 다시 받는다
    const refresh = () => api<DayView & { ok: boolean }>("/api/day").then((r) => {
      if (!r.ok || !r.json) return;
      const { today, real_today, shift, finish, closing } = r.json;
      toDash({ type: "day", day: { today, real_today, shift, finish, closing } });
    }, () => {});
    api("/api/day/finish", { day: d }).then((r) => { done(r.ok); if (r.status === 409) void refresh(); }, () => done(false));
  }, [toDash]);
  // 밤 반성 보기(use-reflection.ts): 하루 마치기 동안·뒤 반성 단계를 재생한다. ?view=reflection&day=YYYY-MM-DD면 그 날을 재생하고 끝에 머문다
  const replay = useMemo(() => { const q = new URLSearchParams(location.search); return q.get("view") === "reflection" ? q.get("day") : null; }, []);
  const graph = useMemo(() => graphOf(dash.habit), [dash.habit]);
  const place = useMemo((): ReflectionPlace | null => {
    const cam = homeId ? BAKE_VIEWS[homeId] : undefined;
    if (!homeData || !cam) return null;
    // 방 모양은 장면만으로, 식탁·싱크대 자리는 엔진이 뜬 뒤에 안다
    const spot = (id: string | null) => {
      const at = id && engineNow ? engineNow.anchor(id, evidenceSurface(homeData.index.objects.get(id)?.type)) : null;
      return at ? { at, px: planToPixel(cam, [at[0], at[2]], at[1]) } : null;
    };
    const tv = [...devices.values()].find((x) => x.kind === HOUSEHOLD_TV)?.id ?? null;
    return { shapes: homeData.index.shapes, table: spot(homeData.tableId), sink: spot(homeData.sinkId), tv: spot(tv) };
  }, [homeData, homeId, engineNow, devices]);
  const reflection = useReflectionView({ day: dash.day, replay, place, graph });
  const momentRooms = useMemo(() => [...new Map(reflection.moments.filter((m) => m.rooms.length).map((m) => [m.rooms.join("+"), m.rooms])).values()], [reflection.moments]);
  // 관찰 학습 켜기·끄기: 상태는 서버 learning 메시지로만 바뀐다
  const onLearning = useCallback((on: boolean) => { void api("/api/learning", { on }).catch(() => {}); }, []);
  // 판단 비교: 오늘(시스템 날)이 정해지거나 바뀌면 고를 날 목록과 기본 날을 받고, 「보기」는 고른 날부터 오늘까지를 받는다
  const today = dash.day?.today ?? null;
  const [compare, setCompare] = useState<CompareDays | null>(null);
  useEffect(() => {
    if (!today) return;
    let live = true;
    api<LeaveCompare>(`/api/leave-compare?to=${encodeURIComponent(today)}`).then((r) => {
      if (live && r.ok && r.json?.ok) setCompare({ days: r.json.days, first: r.json.from?.day ?? null });
    }, () => {});
    return () => { live = false; };
  }, [today]);
  const onCompare = useCallback(async (from: string) => {
    if (!today) return null;
    const r = await api<LeaveCompare>(`/api/leave-compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(today)}`).catch(() => null);
    return r?.ok && r.json?.ok ? r.json : null;
  }, [today]);
  const plan = isOpen(dash.plan) && !awaitingHello ? dash.plan : null;
  const goal = useMemo(() => goalOf(dash), [dash.goal, dash.plan]);
  // 트레이스 줄의 계획 id로 트윈 자리를 찾을 계획: 미리 만든 계획과 최근 계획(열린 계획은 twinFrame이 먼저 본다)
  const tracePlans = useMemo(() => [goal?.plan, ...dash.plans], [goal?.plan, dash.plans]);
  // 시스템 상태 세 줄: 받은 사람 상태 · 마지막 판단 · 목표 · 로봇 · 지금 폰 명령 · 트레이스 줄
  const system = useMemo(() => systemState({ people: dash.people, decision: dash.decision, goal: dash.goal, learning: dash.learning,
    robot: dash.robots.at(-1) ?? null, command: command ?? null, step: currentStep(plan)?.label ?? null, trace: dash.trace,
    timerEndMs: dash.timerEndMs, tvVacancyTimer: dash.tvVacancyTimer }),
  [dash.people, dash.decision, dash.goal, dash.learning, dash.robots, command, plan, dash.trace, dash.timerEndMs, dash.tvVacancyTimer]);
  const map = kind === "iframe"
    ? (
      <TwinStage>
        <Overlay devices={devices} checks={checks} focusId={focusId} />
        <MapReady onReady={setViewerReady} />
        <TwinControls>{!reflection.active && replayNavigation}</TwinControls>
      </TwinStage>
    )
    : (layout: PageLayout) => (
      <BakedStage manual={manual.latest ? manual : undefined} recordedLayout={recordedLayout} home={kind === "three" ? homeId : null} homeData={homeData} layout={layout} trace={dash.trace} plans={tracePlans} plan={dash.plan} destination={destination} eye={dash.eye} connected={connected === true} goal={goal} checks={checks} devices={devices} onEngine={onEngine} onReady={onBakedReady} onTwin={onTwinMarks}
        navigation={replayNavigation} residentFrame={connected === true && !selectedReplay() ? residentFrame : null}
        moment={reflection.active ? reflection.moment : null} momentRooms={momentRooms} />
    );
  return (
    <DashboardScreen
      index={stepIndex(plan)} plan={plan} step={currentStep(plan)} connected={connected} map={map} mapProvidesSettings mapReady={mapReady}
      phone={phone} eye={dash.eye} command={command} onPhoneDelay={onPhoneDelay}
      trace={dash.trace} onTwin={onTwin} seen={seen} sceneRows={sceneRows}
      hub={hub}
      day={dash.day} onFinishDay={onFinishDay} finishFailed={finish.failed} finishReopen={finish.reopen}
      reflection={reflection.active && reflection.moment ? { pane: reflection.moment.pane } : null} reflecting={reflection.active ? reflection.dayAtStart : null}
      learning={dash.learning} onLearning={onLearning}
      compare={compare} onCompare={today ? onCompare : null} system={system} manual={manual.latest || film !== null ? manual : undefined}
      recordedLayout={recordedLayout} replayNavigation={replayNavigation}
    />
  );
}

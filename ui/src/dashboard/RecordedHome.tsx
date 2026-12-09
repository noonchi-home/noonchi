import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { STEP_LABEL } from "../../../src/act/labels";
import type { Zone } from "../../../src/contract/stations.ts";
import type { XZ } from "../../../src/contract/plan";
import { insidePolygon } from "../../../src/layout/browser.ts";
import { BubbleLayer, type EvidencePin } from "./bubbles/BubbleLayer";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { FAN, fanRim, pathOf, planToPixel, Twin3D, useLayoutBox, type MapCamera, type OrthoCamera, type TwinEngine,
  recordedCloidMotion, reviewedCloidCarry, reviewedCupTime, take09ResidentTrack } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, still, toScreen, wholeOf, wideCamera } from "./camera";
import { ACTIVITY_CAMERA_MS, activityFurniture, cameraForActivity } from "./activity-camera";
import { CAMERA_MS, useReducedMotionNow } from "./motion";
import { evidenceSurface, type HomeIndex } from "./home";
import type { SessionController } from "./ManualSessionPane";
import { replayResource, selectedReplay } from "../lib/replay-source";
import type { RecordedEntity, RecordedLocation } from "./recorded-entities";
import { CLOID, cloidMoves, type CloidAt, type CloidWay } from "./cloid-walk";
import { cloidNow, filmAt } from "./cloid-track";
import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track.ts";
import { api } from "../lib/api";
import { filmClock, lastWhere } from "./manual-timeline";
import { nativePoseAt } from "./native-pose";
import { recordedGaze, recordedPovEye } from "./pov-gaze";
import { recordedTwinEvidence, recordedTvState } from "./recorded-twin-evidence";
import { TwinRoute } from "./TwinRoute";
import { TwinChanges } from "./TwinChanges";
import { activeTwinSignals, recordedTwinSignals } from "./twin-signals";
import { recordedTvScreen } from "./twin-tv-screen";
import { recordedSceneChanges } from "./scene-graph";
import { ReplayControls, ReplayFeedback, TwinControls } from "./ReplayControls";

function recordedDestinationLabel(target?: CameraTrackReplay["walks"][number]["to"]) {
  switch (target) {
    case "table": return "식탁";
    case "sink": return "싱크대";
    case "standby": return "대기 자리";
    default: return "도착 지점";
  }
}

/**
 * A saved replay (?replay=<id>) of a baked home: its film's clock drives the twin, whichever film it is.
 * What a film has of its own (registered walks, a reviewed resident track) comes from that replay's files and is looked up by film.
 */
export function isSavedReplay(session: SessionController, layout: RecordedLayout | null | undefined) {
  return !!selectedReplay() && !!layout?.baked && session.latest?.home === layout.home;
}
export interface RecordedLayout {
  home: string; index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; tvId: string | null; baked: boolean;
  source?: string;
  /** 클로이드 걷기 길(cloid-walk.ts). 없으면 클로이드는 시작 자리에만 있다. */
  way?: CloidWay | null;
}

type Start = { position: [number, number]; yaw_deg: number };

function useFilmTime(session: SessionController) {
  const film = filmAt(session);
  const clip = selectedReplay() ? filmClock(session) : null;
  const src = clip && session.exportTime === undefined ? new URL(replayResource(clip.url), location.href).href : null;
  const [mediaMs, setMediaMs] = useState<number | null>(null);
  const [duration, setDuration] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [continuity, setContinuity] = useState(0);
  const clock = session.videoClock;
  const pausedSeconds = session.playing ? null : clip?.seconds;
  useLayoutEffect(() => {
    const video = clock?.current;
    if (!video || !src) { setMediaMs(null); setDuration(0); setSeeking(false); return; }
    const update = () => {
      const current = video.readyState >= 1 && video.currentSrc === src;
      setMediaMs(current ? Math.round(video.currentTime * 1000) : null);
      setDuration(current && Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0);
      setSeeking(current && video.seeking);
    };
    const seek = () => { setContinuity(previous => previous + 1); update(); };
    update();
    const events = ["loadedmetadata", "durationchange", "seeked", "pause", "timeupdate", "emptied"];
    video.addEventListener("seeking", seek);
    for (const event of events) video.addEventListener(event, update);
    let frame: number | undefined;
    const draw = () => { update(); frame = video.requestVideoFrameCallback(draw); };
    if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(draw);
    return () => {
      video.removeEventListener("seeking", seek);
      for (const event of events) video.removeEventListener(event, update);
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    };
  }, [clock, src, pausedSeconds]);
  return {sha: film.sha, ms: session.exportTime ?? (clip ? mediaMs ?? Math.round(clip.seconds * 1000) : film.ms),
    duration, residentMotion: session.playing && mediaMs !== null && !seeking, continuity};
}

/** 그 실행의 시작 자리(GET /api/phone/start-pose). 없거나 받지 못하면 null. */
function useStartPose(): Start | null {
  const [start, setStart] = useState<Start | null>(null);
  useEffect(() => {
    let live = true;
    void api<{ start: Start | null }>(replayResource("/api/phone/start-pose")).then((r) => {
      const s = r.ok ? r.json?.start : null;
      if (live && s) setStart({ position: [s.position[0], s.position[1]], yaw_deg: s.yaw_deg });
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  return start;
}

/** 그 영상의 카메라 길(폰 보정 기록, GET /api/phone/camera-track/<sha>). 없거나(track null) 받지 못하면 null. */
/** 그 영상의 카메라 길과 재생 설정(영상별 placements.json track). 받기 전이면 null. */
function useCameraTrack(sha: string | null): { track: CameraTrack | null; replay: CameraTrackReplay; settled: boolean } | null {
  const [got, setGot] = useState<{ sha: string; track: CameraTrack | null; replay: CameraTrackReplay; settled: boolean } | null>(null);
  useEffect(() => {
    if (!sha) return;
    let live = true;
    void api<{ track: CameraTrack | null; replay?: CameraTrackReplay }>(replayResource(`/api/phone/camera-track/${sha}`)).then((r) => {
      const replay = r.ok ? r.json?.replay : undefined;
      // settled: the film's replay settings were given. Without them where the robot stood in that film is not known.
      if (live) setGot({ sha, track: r.ok ? r.json?.track ?? null : null, replay: replay ?? { use: "pose", walks: [] }, settled: !!replay });
    }).catch(() => {});
    return () => { live = false; };
  }, [sha]);
  return got && got.sha === sha ? { track: got.track, replay: got.replay, settled: got.settled } : null;
}

/** 트윈이 맞출 클로이드 자리: 서 있으면 눈과 보는 방향 시야각 부채꼴 호의 양 끝·가운데, 걷는 중이면 그 이동 길의 처음과 끝(걷는 동안 보기가 흔들리지 않는다). 높이는 눈 높이. */
export function cloidSpots(cloid: CloidAt | null): RecordedLocation[] {
  if (!cloid) return [];
  const { position, yaw_deg, height_m } = cloid.eye;
  const half = FAN.spreadDeg / 2;
  const ends: [number, number][] = cloid.leg ? [cloid.leg[0]!, cloid.leg[cloid.leg.length - 1]!]
    : [position, fanRim(position, yaw_deg, -half), fanRim(position, yaw_deg, 0), fanRim(position, yaw_deg, half)];
  return ends.map((p): RecordedLocation => ({ id: "robot", spot: { position: p, height: height_m } }));
}

/** 폰 보정 기록(카메라 길)이 있으면 트윈이 맞출 자리: 길 전체의 가장 작은 x·y와 가장 큰 x·y(눈 높이). 폰을 돌리거나 걸어도 보기가 흔들리지 않는다. */
export function trackSpots(track: CameraTrack): RecordedLocation[] {
  if (!track.points.length) return [];
  const xs = track.points.map((p) => p.position[0]), ys = track.points.map((p) => p.position[1]);
  const corners: [number, number][] = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
  return corners.map((p): RecordedLocation => ({ id: "robot", spot: { position: p, height: CLOID.height_m } }));
}

const zero = {top:6, right:16, bottom:6, left:16};

type Surfaces = Pick<TwinEngine, "anchor">;
function entityPoint(entity: RecordedLocation, layout: RecordedLayout, engine?: Surfaces | null) {
  const projection = layout.projection;
  const spot = entity.spot;
  if ("position" in spot) return planToPixel(projection,spot.position,spot.height);
  if ("zone" in spot) {
    const zone = layout.zones.find(z => z.id === spot.zone);
    if (!zone?.polygon.length) return null;
    const mark = zone.recorded_positions?.find(p => p.source === layout.source);
    if (mark) return planToPixel(projection, mark.position, mark.height_m);
    const polygon = zone.polygon;
    if (engine) {
      const seats = [...layout.index.objects].filter(([id,o]) => evidenceSurface(o.type) === "seat" &&
        layout.index.roomOf(id) === zone.room && insidePolygon(o.position, polygon));
      const at = seats.length === 1 && engine.anchor(seats[0]![0], "seat");
      if (at) return planToPixel(projection, [at[0], at[2]], at[1]);
    }
    return planToPixel(projection,[polygon.reduce((x,p) => x+p[0],0)/polygon.length,polygon.reduce((y,p) => y+p[1],0)/polygon.length]);
  }
  let id: string | null = spot.object;
  if (id === "table") id = layout.tableId;
  if (id === "sink") id = layout.sinkId;
  if (entity.id === "tv" && !layout.index.objects.has(spot.object)) id = layout.tvId;
  if (!id) return null;
  const object = layout.index.objects.get(id);
  if (!object) return null;
  if (!engine) return planToPixel(projection,object.position);
  const surface = evidenceSurface(object.type ?? (id === layout.sinkId ? "sink_counter" :
    id === layout.tableId ? "dining_table" : id === layout.tvId ? "tv" : undefined));
  const at = engine.anchor(id,surface);
  return at ? planToPixel(projection,[at[0],at[2]],at[1]) : null;
}

type Box = {width:number;height:number};
export function observedFocus(locations: RecordedLocation[], layout: RecordedLayout, engine?: Surfaces | null) {
  const points = locations.map(location => entityPoint(location, layout, engine))
    .filter(p => p !== null);
  return atLeast(boundsOf(points), MIN_FOCUS);
}

export function useEvidencePins(entities: readonly RecordedEntity[] | undefined, layout: RecordedLayout | undefined,
  cam: MapCamera | null, box: Box, engine: TwinEngine | null, nativeCups = false): EvidencePin[] {
  const [drawn,setDrawn] = useState<MapCamera|null>(null);
  const active = !!entities?.length && !!layout;
  useLayoutEffect(() => {
    if (!active) return;
    setDrawn(engine?.current() ?? null);
    return engine?.onView(setDrawn);
  }, [engine, active]);
  const view = engine && drawn ? drawn : cam;
  if (!entities || !layout || (layout.baked && !engine) || !view || !box.width || !box.height) return [];
  const pins: EvidencePin[] = [];
  for (const entity of entities) {
    if (nativeCups && isCupLocation(entity)) continue;
    const at = entityPoint(entity, layout, engine);
    if (!at) continue;
    const {x,y} = toScreen(view,box,at);
    if (x < 0 || x > box.width || y < 0 || y > box.height) continue;
    const device = entity.id === "tv" && "object" in entity.spot
      ? (layout.index.objects.has(entity.spot.object) ? entity.spot.object : layout.tvId) : null;
    const group = pins.find(pin => pin.p.x === x && pin.p.y === y && pin.device === device);
    if (group) group.entities.push(entity);
    else pins.push({entities:[entity],p:{x,y,visible:true},device});
  }
  return pins;
}

export function isCupLocation({id}: RecordedLocation) {
  return id === "cup" || id === "cup-last-place" || /^object-cup(?:_\d+)?$/.test(id);
}

export function RecordedHome({session,layout,onReady,navigation}: {session: SessionController; layout?: RecordedLayout; onReady?: () => void; navigation?: ReactNode}) {
  const area = useRef<HTMLDivElement>(null);
  const box = useLayoutBox(area);
  const [engine,setEngine] = useState<TwinEngine|null>(null);
  const matching = layout && layout.home === session.latest?.home ? layout : null;
  const frame = session.space;
  const projection = matching?.projection;
  // 클로이드: 그 영상의 카메라 길(폰 보정 기록)이 있으면 눈은 그 길을 따르고(cloid-track.ts), 없으면 시작 자리에서
  // 이동 단계(식탁·싱크대로 가기) 동안 격자 길을 걷는다(cloid-walk.ts). 남은 길·이동 길은 둘 다 이동 단계 격자 길. 둘 다 모르면 기록된 프레임 카메라.
  // 영상별 재생 설정(yaw · video)이면 자리는 걷기 길, 방향만 카메라 길
  const start = useStartPose();
  const { sha: filmSha, ms: filmMs, duration, residentMotion, continuity } = useFilmTime(session);
  const fetched = useCameraTrack(filmSha);
  const track = fetched?.track && matching && fetched.track.home === matching.home && fetched.track.sha === filmSha ? fetched.track : null;
  const replay = fetched?.replay;
  const replayed = !!selectedReplay();
  const saved = isSavedReplay(session, matching);
  // The film's registered walks place the robot. Until they are read, and when the film has neither replay settings nor a camera path,
  // the robot is not drawn: the start position would be a guess.
  const registered = saved && replay?.use === "video";
  const unsettled = replayed && (!fetched || (!fetched.settled && !track));
  const native = useMemo(() => registered || unsettled
    ? nativePoseAt(registered && (!fetched?.track || track) ? {replay, track, filmSha, body:true} : null, filmMs ?? NaN)
    : null, [registered, unsettled, replay, fetched, track, filmMs, filmSha]);
  const exporting = session.exportTime !== undefined;
  const filmNow = useRef(filmMs);
  filmNow.current = filmMs;
  const filmClock = useCallback(() => filmNow.current ?? performance.now(), []);
  const gaze = useMemo(() => recordedGaze(registered ? track : null), [registered, track]);
  const registeredEye = native ? recordedPovEye(native, gaze) : null;
  const moves = useMemo(() => session.clipStartMs === undefined ? [] : cloidMoves(session.through, session.clipStartMs),
    [session.through, session.clipStartMs]);
  const cloid = useMemo(() => {
    if (native) return registeredEye ? {eye: registeredEye, route: native.route, leg: native.leg, moving: !!native.leg, walkEye: undefined} : null;
    return matching && filmMs !== null ? cloidNow({start, moves, way: matching.way ?? null, track, ms: filmMs, replay}) : null;
  }, [native, registeredEye, start, matching, moves, track, filmMs, replay]);
  // 트윈은 관찰한 것과 클로이드를 함께 맞춘다(라이브 대시보드도 지켜볼 때 클로이드가 있는 방을 맞춘다).
  // 자리가 걷기 길이면(walkEye) 걷기 방향으로 맞춘다: 기록 방향을 쓰면 폰을 돌릴 때마다 보기가 흔들린다
  const spots = !native && track && !cloid?.walkEye ? trackSpots(track) : cloidSpots(cloid?.walkEye ? { ...cloid, eye: cloid.walkEye } : cloid);
  const focus = frame && matching ? observedFocus([...frame.focus, ...spots], matching, engine) : null;
  // 구운 집이면 어느 영상이든 실시간 대시보드와 같은 관찰 근거로 인물·컵을 놓는다. 검수한 동작이 있는 영상(09)은 그 위에 손으로 맞춘 동작을 얹는다
  const evidence = useMemo(() => matching?.baked && filmSha && filmMs !== null
    ? {...recordedTwinEvidence(session.through,filmSha,filmMs,matching.index,matching.zones),
      ...(saved && {residentReplay:{home:matching.home,film:filmSha,ms:filmMs}})} : null,
    [saved, matching, filmSha, filmMs, session.through]);
  const whole = matching ? wholeOf(matching.index.shapes) : null;
  const furniture = useMemo(() => matching?.baked ? activityFurniture(matching.projection, matching.index, engine) : null,
    [matching?.baked, matching?.projection, matching?.index, engine]);
  const residentTrack = useMemo(() => engine && saved && matching && filmSha
    ? take09ResidentTrack(engine, {home: matching.home, film: filmSha}) : null, [engine, saved, matching, filmSha]);
  const occupant = filmMs === null ? null : residentTrack?.(filmMs);
  const registeredWalk = filmMs === null ? undefined : replay?.walks.find(walk => walk.fromMs <= filmMs && filmMs < walk.toMs);
  const recordedMove = filmMs === null ? undefined : moves.find(move => move.atMs <= filmMs && (move.endMs === null || filmMs < move.endMs));
  const routeLabel = recordedDestinationLabel(registeredWalk?.to ?? recordedMove?.target);
  const changes = useMemo(() => filmSha && filmMs !== null ? recordedSceneChanges(session.through, filmSha, filmMs) : [],
    [session.through,filmSha,filmMs]);
  const segment = session.point.segment;
  const segmentPoints = useMemo(() => segment ? session.points.filter(point => point.segment === segment) : [], [session.points,segment]);
  const signalHistory = useMemo(() => recordedTwinSignals(segmentPoints,matching?.tvId ?? null), [segmentPoints,matching?.tvId]);
  const signals = useMemo(() => filmMs === null ? [] : activeTwinSignals(signalHistory,filmMs), [filmMs,signalHistory]);
  const arrival = filmMs === null || !replay ? undefined : lastWhere(replay.walks, walk => !!walk.path?.length && walk.toMs <= filmMs);
  // Robot state changes may arrive after the film shows the robot already working at a surface.
  const workspace = arrival?.to === "table" ? matching?.tableId : arrival?.to === "sink" ? matching?.sinkId : null;
  const lead = workspace ? 0 : ACTIVITY_CAMERA_MS;
  const walkWindow = filmMs === null ? -1 : replay?.walks.findIndex(walk => saved
    ? walk.fromMs <= filmMs && filmMs < walk.toMs
    : walk.fromMs - lead <= filmMs && filmMs <= walk.toMs + ACTIVITY_CAMERA_MS) ?? -1;
  const cameraWalk = replay?.walks[walkWindow];
  const walkStart = replay?.walks[walkWindow - 1]?.path?.at(-1) ?? replay?.start;
  const travel: readonly XZ[] = cameraWalk?.path?.length
    ? [...(walkStart ? [walkStart] : []), ...cameraWalk.path]
    : cloid?.leg ?? [];
  const travelTarget = cameraWalk?.to ?? (travel.length ? recordedMove?.target : undefined);
  const cameraStep = filmMs === null ? undefined : lastWhere(session.points, point =>
    !!point.playback && point.segment === session.point.segment && point.playback.url === session.point.playback?.url &&
    point.playback.seconds * 1000 <= filmMs && point.delivery?.topic === "/robot/changes")?.delivery?.step?.label;
  const actionFocus = arrival ? workspace : cameraStep === STEP_LABEL.pickCup ? matching?.tableId
    : cameraStep === STEP_LABEL.placeCup ? matching?.sinkId : null;
  const seat = occupant?.focusSeat;
  const standby = arrival?.to === "standby" && arrival.room === "living" ? matching?.tvId : null;
  const focusId = travel.length
    ? travelTarget === "table" ? matching?.tableId : travelTarget === "sink" ? matching?.sinkId : null
    : actionFocus ?? seat ?? standby ?? evidence?.activity?.id;
  const trackedRoute = useMemo(() => track?.points.map(point => point.position) ?? [], [track]);
  const framingRoute = travel.length || focusId || native ? travel : trackedRoute;
  const robot = cloid?.eye.position;
  const resident = occupant?.placement ? [occupant.placement.at[0],occupant.placement.at[2]] as const : evidence?.person;
  const want = projection && matching && box.width && box.height
    ? matching.baked ? cameraForActivity({view:projection, box, furniture, focus:focusId ?? null, route:framingRoute, resident, robot,
      contextual:saved, robotWorking:saved && !!actionFocus})
    : wideCamera(projection,box,focus ?? livedOf(matching.index.shapes),zero,whole) : null;
  const last = useRef<MapCamera | null>(null);
  const cam = !exporting && want && last.current && still(last.current,want) ? last.current : want;
  useLayoutEffect(() => { last.current = cam; });
  const pins = useEvidencePins(frame?.entities, matching ?? undefined, cam, box, engine, !!matching?.baked);
  const reducedMotion = useReducedMotionNow();
  const moveMs = saved || reducedMotion || exporting || !session.playing ? 0 : CAMERA_MS;
  useLayoutEffect(() => {
    if (session.exportTime !== undefined) engine?.setArchiveTime(session.exportTime);
  },[engine,session.exportTime]);
  // 걷는 동안·길을 따르는 동안은 영상 내보내기가 매 프레임 찍도록 움직이는 중으로 답한다
  const robotMoving = !!cloid?.moving;
  const reviewedReach = evidence !== null && reviewedCloidCarry(reviewedCupTime(evidence));
  const robotMotion = useMemo(() => filmMs === null ? null : recordedCloidMotion(session.through, session.clipStartMs, filmMs, robotMoving, reviewedReach),
    [session.through, session.clipStartMs, filmMs, robotMoving, reviewedReach]);
  const walking = useRef(false);
  walking.current = robotMoving || robotMotion?.clip === "CloidAct" || !!native?.moving;
  useEffect(() => {
    if (!exporting || !engine) return;
    const inspect=(e:Event) => { (e as CustomEvent<{moving:boolean}>).detail.moving=engine.archiveMoving || walking.current; };
    window.addEventListener("noonchi-archive-motion",inspect);
    return () => window.removeEventListener("noonchi-archive-motion",inspect);
  },[exporting,engine]);
  const camera = native ? registeredEye : cloid?.eye ?? frame?.camera;
  useEffect(() => {
    engine?.setEye(camera ? {...camera,at:"",tracking:"ok"} : null, robotMotion, native !== null, native?.chassis?.yawDeg);
  }, [engine,camera,robotMotion,native]);
  const television = saved ? recordedTvState(session.through, matching?.tvId ?? null, session.clipStartMs, filmMs ?? 0) : null;
  const tv = saved ? television : frame?.power;
  const id = tv && matching?.index.objects.has(tv.id) ? tv.id : matching?.tvId;
  const recordedScreen = useMemo(() => id && filmSha && filmMs !== null
    ? recordedTvScreen({rows:session.through,points:segmentPoints,television:id,sha:filmSha,ms:filmMs}) : null,
    [id,filmSha,filmMs,session.through,segmentPoints]);
  const screenPower = recordedScreen ?? (saved ? (television?.initial ? television.value : "off") : tv?.value) ?? "off";
  useLayoutEffect(() => {
    if (!engine || !id || !engine.states.getAttrs(id)?.power) return;
    if (engine.states.setDisplayPower(id,screenPower)) engine.requestRender();
  }, [engine,id,screenPower]);
  useLayoutEffect(() => () => {
    if (engine && id && engine.states.setDisplayPower(id,null)) engine.requestRender();
  }, [engine,id]);
  const replaySelected = !!selectedReplay();
  return <section aria-label="집 평면도" className="h-full min-h-0">
    <div ref={area} className="relative size-full overflow-hidden">
      {matching && projection && cam && <>
        {matching.baked && <Twin3D key={matching.home} home={matching.home} box={box} view={cam}
          evidence={evidence} showActivitySeat={!!evidence?.activity?.withResident} animateResident={residentMotion && !reducedMotion && !exporting}
          residentContinuity={continuity} moveMs={moveMs}
          onEngine={setEngine} onReady={onReady}/>}
        {!engine && matching.index.shapes.map(room => <LineDrawSvg key={room.id}
          className="absolute inset-0" path={pathOf(room.floor.map(p => {const s=toScreen(cam,box,p);return [s.x,s.y];}))}
          width={box.width} height={box.height} tone="roomEdge" strokeWidth={1}/>)}
        {(cloid?.moving || cloid?.planned) && cloid.route && <TwinRoute route={cloid.route} label={routeLabel} projection={projection} cam={cam} box={box} engine={engine}/>}
        <BubbleLayer checks={[]} devices={new Map()} points={new Map()} pins={pins}/>
        {engine && <TwinChanges changes={changes} signals={signals} engine={engine} evidence={evidence} home={matching.index} box={box}
          clock={filmClock} view={cam} moveMs={moveMs}/>}
      </>}
      <TwinControls>{!exporting && (replaySelected || navigation) && <>
        {replaySelected && <ReplayControls session={session} ms={filmMs ?? 0} duration={duration}/>}
        {navigation}
        {replayed && filmSha && <ReplayFeedback session={session} sha={filmSha} ms={filmMs ?? 0} television={television}/>}
      </>}</TwinControls>
    </div>
  </section>;
}

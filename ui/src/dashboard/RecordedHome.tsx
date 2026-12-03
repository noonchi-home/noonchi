import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Zone } from "../../../src/contract/stations.ts";
import { insidePolygon } from "../../../src/layout/browser.ts";
import { BubbleLayer, type EvidencePin } from "./bubbles/BubbleLayer";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { FAN, fanRim, pathOf, planToPixel, Twin3D, useLayoutBox, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, toScreen, wholeOf, wideCamera } from "./camera";
import { CAMERA_MS, useReducedMotionNow } from "./motion";
import { evidenceSurface, type HomeIndex } from "./home";
import type { SessionController } from "./ManualSessionPane";
import type { RecordedEntity, RecordedLocation } from "./recorded-entities";
import { CLOID, cloidMoves, type CloidAt, type CloidWay } from "./cloid-walk";
import { cloidNow, filmAt } from "./cloid-track";
import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track.ts";
import { lineLayers } from "./marks";
import { api } from "../lib/api";

export interface RecordedLayout {
  home: string; index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; tvId: string | null; baked: boolean;
  source?: string;
  /** 클로이드 걷기 길(cloid-walk.ts). 없으면 클로이드는 시작 자리에만 있다. */
  way?: CloidWay | null;
}

type Start = { position: [number, number]; yaw_deg: number };
/** 그 실행의 시작 자리(GET /api/phone/start-pose). 없거나 받지 못하면 null. */
function useStartPose(): Start | null {
  const [start, setStart] = useState<Start | null>(null);
  useEffect(() => {
    let live = true;
    void api<{ start: Start | null }>("/api/phone/start-pose").then((r) => {
      const s = r.ok ? r.json?.start : null;
      if (live && s) setStart({ position: [s.position[0], s.position[1]], yaw_deg: s.yaw_deg });
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  return start;
}

/** 그 영상의 카메라 길(폰 보정 기록, GET /api/phone/camera-track/<sha>). 없거나(track null) 받지 못하면 null. */
/** 그 영상의 카메라 길과 재생 설정(영상별 placements.json track). 받기 전이면 null. */
function useCameraTrack(sha: string | null): { track: CameraTrack | null; replay: CameraTrackReplay } | null {
  const [got, setGot] = useState<{ sha: string; track: CameraTrack | null; replay: CameraTrackReplay } | null>(null);
  useEffect(() => {
    if (!sha) return;
    let live = true;
    void api<{ track: CameraTrack | null; replay?: CameraTrackReplay }>(`/api/phone/camera-track/${sha}`).then((r) => {
      if (live) setGot({ sha, track: r.ok ? r.json?.track ?? null : null, replay: (r.ok ? r.json?.replay : undefined) ?? { use: "pose", walks: [] } });
    }).catch(() => {});
    return () => { live = false; };
  }, [sha]);
  return got && got.sha === sha ? { track: got.track, replay: got.replay } : null;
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

/** 클로이드가 걷는 중 남은 길: 21st.dev Line Draw SVG 경로 선(계획 선과 같은 route 색·굵기). 엔진 카메라가 움직이면 따라간다. 격자 점은 그리지 않는다. */
function CloidRoute({ route, projection, cam, box, engine }: {
  route: [number, number][]; projection: OrthoCamera; cam: MapCamera; box: { width: number; height: number }; engine: TwinEngine | null;
}) {
  const [drawn, setDrawn] = useState<MapCamera | null>(null);
  useLayoutEffect(() => {
    setDrawn(engine?.current() ?? null);
    return engine?.onView(setDrawn);
  }, [engine]);
  const view = engine && drawn ? drawn : cam;
  const points = route.map((p) => toScreen(view, box, planToPixel(projection, p)));
  if (points.length < 2) return null;
  const d = `M${points.map((s) => `${s.x.toFixed(1)},${s.y.toFixed(1)}`).join("L")}`;
  return <div data-cloid-route className="absolute inset-0">
    {lineLayers("route", d, 1).map((l, i) => <LineDrawSvg key={i} tone={l.tone} path={l.d} strokeWidth={l.width} width={box.width} height={box.height} className="absolute inset-0 h-full w-full"/>)}
  </div>;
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
  cam: MapCamera | null, box: Box, engine: TwinEngine | null): EvidencePin[] {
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

export function RecordedHome({session,layout}: {session:SessionController;layout?:RecordedLayout}) {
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
  const { sha: filmSha, ms: filmMs } = filmAt(session);
  const fetched = useCameraTrack(filmSha);
  const track = fetched?.track && matching && fetched.track.home === matching.home ? fetched.track : null;
  const replay = fetched?.replay;
  const moves = useMemo(() => session.clipStartMs === undefined ? [] : cloidMoves(session.through, session.clipStartMs),
    [session.through, session.clipStartMs]);
  const cloid = useMemo(() => matching && filmMs !== null ? cloidNow({ start, moves, way: matching.way ?? null, track, ms: filmMs, replay }) : null,
    [start, matching, moves, track, filmMs, replay]);
  // 트윈은 관찰한 것과 클로이드를 함께 맞춘다(라이브 대시보드도 지켜볼 때 클로이드가 있는 방을 맞춘다).
  // 자리가 걷기 길이면(walkEye) 걷기 방향으로 맞춘다: 기록 방향을 쓰면 폰을 돌릴 때마다 보기가 흔들린다
  const spots = track && !cloid?.walkEye ? trackSpots(track) : cloidSpots(cloid?.walkEye ? { ...cloid, eye: cloid.walkEye } : cloid);
  const focus = frame && matching ? observedFocus([...frame.focus, ...spots], matching, engine) : null;
  const cam = projection && matching && box.width && box.height ? wideCamera(projection,box,focus ?? livedOf(matching.index.shapes),zero,wholeOf(matching.index.shapes)) : null;
  const pins = useEvidencePins(frame?.entities, matching ?? undefined, cam, box, engine);
  const reducedMotion = useReducedMotionNow();
  useLayoutEffect(() => {
    if (session.exportTime !== undefined) engine?.setArchiveTime(session.exportTime);
  },[engine,session.exportTime]);
  const exporting=session.exportTime !== undefined;
  // 걷는 동안·길을 따르는 동안은 영상 내보내기가 매 프레임 찍도록 움직이는 중으로 답한다
  const walking = useRef(false);
  walking.current = !!cloid?.moving;
  useEffect(() => {
    if (!exporting || !engine) return;
    const inspect=(e:Event) => { (e as CustomEvent<{moving:boolean}>).detail.moving=engine.archiveMoving || walking.current; };
    window.addEventListener("noonchi-archive-motion",inspect);
    return () => window.removeEventListener("noonchi-archive-motion",inspect);
  },[exporting,engine]);
  const camera = cloid?.eye ?? frame?.camera;
  useEffect(() => {
    engine?.setEye(camera ? {...camera,at:"",tracking:"ok"} : null);
  }, [engine,camera]);
  const tv = frame?.power;
  const id = tv && matching?.index.objects.has(tv.id) ? tv.id : matching?.tvId;
  useEffect(() => {
    if (!engine || !id || !engine.states.getAttrs(id)?.power) return;
    engine.states.setState(id,"power",tv?.value ?? "off");
    engine.requestRender();
    return () => {
      if (engine.states.getAttrs(id)?.power) {engine.states.setState(id,"power","off");engine.requestRender();}
    };
  }, [engine,id,tv?.value]);
  return <section aria-label="집 평면도" className="flex h-full min-h-0 flex-col">
    <div ref={area} className="relative min-h-0 flex-1 overflow-hidden">
      {matching && projection && cam && <>
        {matching.baked && <Twin3D key={matching.home} home={matching.home} box={box} view={cam} moveMs={reducedMotion || (!session.playing && session.exportTime === undefined) ? 0 : CAMERA_MS} onEngine={setEngine}/>}
        {!engine && matching.index.shapes.map(room => <LineDrawSvg key={room.id}
          className="absolute inset-0" path={pathOf(room.floor.map(p => {const s=toScreen(cam,box,p);return [s.x,s.y];}))}
          width={box.width} height={box.height} tone="roomEdge" strokeWidth={1}/>)}
        {cloid?.route && <CloidRoute route={cloid.route} projection={projection} cam={cam} box={box} engine={engine}/>}
        <BubbleLayer checks={[]} devices={new Map()} points={new Map()} pins={pins}/>
      </>}
    </div>
  </section>;
}

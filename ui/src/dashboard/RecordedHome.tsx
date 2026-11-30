import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Zone } from "../../../src/contract/stations.ts";
import { insidePolygon } from "../../../src/layout/browser.ts";
import { BubbleLayer, type EvidencePin } from "./bubbles/BubbleLayer";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { pathOf, planToPixel, Twin3D, useLayoutBox, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, toScreen, wholeOf, wideCamera } from "./camera";
import { CAMERA_MS, useReducedMotionNow } from "./motion";
import { evidenceSurface, type HomeIndex } from "./home";
import type { SessionController } from "./ManualSessionPane";
import type { RecordedEntity, RecordedLocation } from "./recorded-entities";

export interface RecordedLayout {
  home: string; index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; tvId: string | null; baked: boolean;
  source?: string;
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
  const focus = frame && matching ? observedFocus(frame.focus, matching, engine) : null;
  const cam = projection && matching && box.width && box.height ? wideCamera(projection,box,focus ?? livedOf(matching.index.shapes),zero,wholeOf(matching.index.shapes)) : null;
  const pins = useEvidencePins(frame?.entities, matching ?? undefined, cam, box, engine);
  const reducedMotion = useReducedMotionNow();
  useLayoutEffect(() => {
    if (session.exportTime !== undefined) engine?.setArchiveTime(session.exportTime);
  },[engine,session.exportTime]);
  const exporting=session.exportTime !== undefined;
  useEffect(() => {
    if (!exporting || !engine) return;
    const inspect=(e:Event) => { (e as CustomEvent<{moving:boolean}>).detail.moving=engine.archiveMoving; };
    window.addEventListener("noonchi-archive-motion",inspect);
    return () => window.removeEventListener("noonchi-archive-motion",inspect);
  },[exporting,engine]);
  const camera = frame?.camera;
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
        <BubbleLayer checks={[]} devices={new Map()} points={new Map()} pins={pins}/>
      </>}
    </div>
  </section>;
}

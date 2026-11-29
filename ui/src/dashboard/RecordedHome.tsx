import { Coffee, MapPin, Monitor, UserRound, UsersRound } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Zone } from "../../../src/contract/stations.ts";
import { Status } from "../components/ui/status";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { pathOf, planToPixel, Twin3D, useLayoutBox, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, toScreen, wholeOf, wideCamera } from "./camera";
import { CAMERA_MS, useReducedMotionNow } from "./motion";
import type { HomeIndex } from "./home";
import type { SessionController } from "./ManualSessionPane";
import type { RecordedEntity, RecordedLocation } from "./recorded-entities";

export interface RecordedLayout {
  home: string; index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; tvId: string | null; baked: boolean;
}
const symbols: Partial<Record<RecordedEntity["id"], typeof MapPin>> = {
  tv:Monitor, cup:Coffee, "cup-last-place":Coffee, seat:UsersRound, resident:UserRound, detection:UserRound,
};
const zero = {top:6, right:16, bottom:6, left:16};

function entityPoint(entity: RecordedLocation, layout: RecordedLayout, projection: OrthoCamera) {
  const spot = entity.spot;
  if ("position" in spot) return planToPixel(projection,spot.position,spot.height);
  if ("zone" in spot) {
    const polygon = layout.zones.find(z => z.id === spot.zone)?.polygon;
    if (!polygon?.length) return null;
    return planToPixel(projection,[polygon.reduce((x,p) => x+p[0],0)/polygon.length,polygon.reduce((y,p) => y+p[1],0)/polygon.length]);
  }
  let id: string | null = spot.object;
  if (id === "table") id = layout.tableId;
  if (id === "sink") id = layout.sinkId;
  if (entity.id === "tv" && !layout.index.objects.has(spot.object)) id = layout.tvId;
  const object = id ? layout.index.objects.get(id) : null;
  return object ? planToPixel(projection,object.position) : null;
}

type Box = {width:number;height:number};
export function observedFocus(locations: RecordedLocation[], layout: RecordedLayout) {
  const points = locations.map(location => entityPoint(location, layout, layout.projection))
    .filter(p => p !== null);
  return atLeast(boundsOf(points), MIN_FOCUS);
}

function Markers({entities,layout,cam,box,engine}: {entities:RecordedEntity[];layout:RecordedLayout;cam:MapCamera;box:Box;engine:TwinEngine|null}) {
  const [drawn,setDrawn] = useState<MapCamera|null>(null);
  useLayoutEffect(() => {
    setDrawn(engine?.current() ?? null);
    return engine?.onView(setDrawn);
  }, [engine]);
  const view = engine && drawn ? drawn : cam;
  const projection = layout.projection;
  if (!box.width || !box.height) return null;
  const pins: {entities:RecordedEntity[]; x:number; y:number; left:boolean; tagY:number}[] = [];
  for (const entity of entities) {
    const p = entityPoint(entity,layout,projection);
    if (!p) continue;
    const {x,y} = toScreen(view,box,p);
    if (x < 0 || x > box.width || y < 0 || y > box.height) continue;
    const at = pins.find(pin => pin.x === x && pin.y === y);
    if (at) at.entities.push(entity);
    else pins.push({entities:[entity],x,y,left:x < box.width*.5,tagY:y});
  }
  for (const left of [true,false]) {
    const side = pins.filter(pin => pin.left === left).sort((a,b) => a.y-b.y);
    let last = -20;
    for (const p of side) { p.tagY = Math.max(15,Math.min(box.height-15,p.y),last+29); last = p.tagY; }
    let bottom = box.height+14;
    for (const p of [...side].reverse()) { p.tagY=Math.min(p.tagY,bottom-29); bottom=p.tagY; }
  }
  return <div role="list" aria-label="공간 상태" className="pointer-events-none absolute inset-0 overflow-hidden">
    {pins.map(({entities:group,x,y,left,tagY}) => {
      const entity = group.find(e => e.id === "resident") ?? group[0]!;
      const Icon = entity.id === "robot" ? null : symbols[entity.id] ?? MapPin;
      const tagX = left ? 10 : box.width-10;
      const d = 'M'+x+','+y+' L'+tagX+','+tagY;
      return <div key={entity.id} role="listitem">
        <LineDrawSvg path={d} width={box.width} height={box.height} className="absolute inset-0" tone="routeCasing" strokeWidth={3}/>
        <LineDrawSvg path={d} width={box.width} height={box.height} className="absolute inset-0" tone="routeEdge" strokeWidth={1.5}/>
        {Icon && <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{left:x,top:y}}>
          <Status className="p-1"><Icon aria-hidden="true" className="size-3"/></Status>
        </div>}
        <div className="absolute -translate-y-1/2" style={{...(left ? {left:10} : {right:10}),top:tagY}}>
          <Status>
            {group.map((pin,index) => <span key={pin.id} data-recorded-pin={pin.id}>
              {index > 0 && "· "}{pin.label}
            </span>)}
          </Status>
        </div>
      </div>;
    })}
  </div>;
}

export function LiveManualEvidence({session,layout,cam,box,engine}: {session:SessionController;layout:RecordedLayout;cam:MapCamera;box:Box;engine:TwinEngine|null}) {
  const frame = session.space;
  return frame && <Markers entities={frame.entities} layout={layout} cam={cam} box={box} engine={engine}/>;
}

export function RecordedHome({session,layout}: {session:SessionController;layout?:RecordedLayout}) {
  const area = useRef<HTMLDivElement>(null);
  const box = useLayoutBox(area);
  const [engine,setEngine] = useState<TwinEngine|null>(null);
  const matching = layout && layout.home === session.latest?.home ? layout : null;
  const frame = session.space;
  const projection = matching?.projection;
  const focus = frame && matching ? observedFocus(frame.focus, matching) : null;
  const cam = projection && matching && box.width && box.height ? wideCamera(projection,box,focus ?? livedOf(matching.index.shapes),zero,wholeOf(matching.index.shapes)) : null;
  const reducedMotion = useReducedMotionNow();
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
        {matching.baked && <Twin3D key={matching.home} home={matching.home} box={box} view={cam} moveMs={reducedMotion || !session.playing ? 0 : CAMERA_MS} onEngine={setEngine}/>}
        {!engine && matching.index.shapes.map(room => <LineDrawSvg key={room.id}
          className="absolute inset-0" path={pathOf(room.floor.map(p => {const s=toScreen(cam,box,p);return [s.x,s.y];}))}
          width={box.width} height={box.height} tone="roomEdge" strokeWidth={1}/>)}
        {frame && <Markers entities={frame.entities} layout={matching} cam={cam} box={box} engine={engine}/>}
      </>}
    </div>
  </section>;
}

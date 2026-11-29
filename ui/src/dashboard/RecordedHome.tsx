import { Camera, Coffee, MapPin, Monitor, Radio, ScanEye, UserRound, UsersRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Zone } from "../../../src/contract/stations.ts";
import { Status } from "../components/ui/status";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { pathOf, planToPixel, Twin3D, useLayoutBox, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { livedOf, toScreen, wholeOf, wideCamera } from "./camera";
import type { HomeIndex } from "./home";
import { recordingAt } from "./manual-timeline";
import type { SessionController } from "./ManualSessionPane";
import { recordedEntities, type RecordedEntity } from "./recorded-entities";
import { WORDS } from "./words";

export interface RecordedLayout {
  home: string; index: HomeIndex; zones: Zone[]; projection: OrthoCamera; tableId: string | null; sinkId: string | null; tvId: string | null; baked: boolean;
}
const symbols = {tv:Monitor, cup:Coffee, seat:UsersRound, resident:UserRound, performer:UserRound, detection:UserRound, camera:Camera, command:Radio, robot:ScanEye};
const marks = {tv:"brand",seat:"delivery",cup:"warning",resident:"delivery",performer:"warning",camera:"scrim"} as const;
const zero = {top:6, right:16, bottom:6, left:16};

export function filmClock(session: Pick<SessionController,"latest"|"seekKey"|"point">) {
  return session.seekKey === session.point.key && session.latest ? recordingAt(session.latest,session.point) : session.point.playback;
}
function useRecordedFrame(session: SessionController, television?: string | null) {
  const clip = session.live ? null : filmClock(session);
  return useMemo(() => session.latest ? recordedEntities({entries:session.latest.entries,session:session.latest.session,seq:session.seq},session.stateDeliveries,clip,session.through,television) : null,
    [session.latest,session.seq,session.through,session.stateDeliveries,clip?.url,clip?.seconds,television]);
}

function entityPoint(entity: RecordedEntity, layout: RecordedLayout, projection: OrthoCamera) {
  const spot = entity.spot;
  if (!spot) return null;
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
function Markers({entities,layout,cam,box}: {entities:RecordedEntity[];layout:RecordedLayout;cam:MapCamera;box:Box}) {
  const projection = layout.projection;
  if (!box.width || !box.height) return null;
  const pins: {entities:RecordedEntity[]; x:number; y:number; left:boolean; tagY:number}[] = [];
  for (const entity of entities) {
    const p = entityPoint(entity,layout,projection);
    if (!p) continue;
    const {x,y} = toScreen(cam,box,p);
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
  return <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
    {pins.map(({entities:group,x,y,left,tagY}) => {
      const entity = group.find(e => e.id === "resident") ?? group[0]!;
      const Icon = symbols[entity.id as keyof typeof symbols] ?? MapPin;
      const tagX = left ? 10 : box.width-10;
      const d = 'M'+x+','+y+' L'+tagX+','+tagY;
      return <div key={entity.id} data-recorded-pin={entity.id}>
        <LineDrawSvg path={d} width={box.width} height={box.height} className="absolute inset-0" tone="routeCasing" strokeWidth={3}/>
        <LineDrawSvg path={d} width={box.width} height={box.height} className="absolute inset-0" tone="delivery" strokeWidth={1.5}/>
        <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{left:x,top:y}}>
          <Status variant={marks[entity.id as keyof typeof marks] ?? "brand"} className="p-1"><Icon aria-hidden="true" className="size-3"/></Status>
        </div>
        <div className="absolute -translate-y-1/2" style={{...(left ? {left:10} : {right:10}),top:tagY}}>
          <Status variant={marks[entity.id as keyof typeof marks] ?? "brand"}>{entity.label}
            {group.some(e => e.id === "performer" && e !== entity) && " · 시연자"}
            {group.some(e => e.id === "command" && e !== entity) && " · 명령 수신"}
          </Status>
        </div>
      </div>;
    })}
  </div>;
}

function Evidence({entities}: {entities:RecordedEntity[]}) {
  return <div className="flex flex-wrap items-center gap-1 px-2 py-1" aria-label="트윈 관찰 기록">
    {entities.map(e => {
      const Icon = symbols[e.id as keyof typeof symbols] ?? MapPin;
      return <Status key={e.id} data-recorded-entity={e.id} variant={e.id === "command" && e.detail ? "brand" : "default"}>
        <Icon aria-hidden="true" className="size-3"/>{e.label}{e.detail && " · "+e.detail}
      </Status>;
    })}
  </div>;
}

export function LiveManualEvidence({session,layout,cam,box}: {session:SessionController;layout:RecordedLayout;cam:MapCamera;box:Box}) {
  const frame = useRecordedFrame(session,layout.tvId);
  return frame && <><Markers entities={frame.entities} layout={layout} cam={cam} box={box}/>
    <div className="pointer-events-none absolute inset-x-0 bottom-0"><Evidence entities={frame.entities}/></div></>;
}

export function RecordedHome({session,layout}: {session:SessionController;layout?:RecordedLayout}) {
  const area = useRef<HTMLDivElement>(null);
  const box = useLayoutBox(area);
  const [engine,setEngine] = useState<TwinEngine|null>(null);
  const matching = layout && layout.home === session.latest?.home ? layout : null;
  const frame = useRecordedFrame(session,matching?.tvId);
  const projection = matching?.projection;
  const cam = projection && matching && box.width && box.height ? wideCamera(projection,box,livedOf(matching.index.shapes),zero,wholeOf(matching.index.shapes)) : null;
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
  return <section aria-label={WORDS.manual.twin} className="flex h-full min-h-0 flex-col">
    <div ref={area} className="relative min-h-0 flex-1 overflow-hidden">
      {matching && projection && cam && <>
        {matching.baked && <Twin3D key={matching.home} home={matching.home} box={box} view={cam} moveMs={0} onEngine={setEngine}/>}
        {!engine && matching.index.shapes.map(room => <LineDrawSvg key={room.id}
          className="absolute inset-0" path={pathOf(room.floor.map(p => {const s=toScreen(cam,box,p);return [s.x,s.y];}))}
          width={box.width} height={box.height} tone="roomEdge" strokeWidth={1}/>)}
        {frame && <Markers entities={frame.entities} layout={matching} cam={cam} box={box}/>}
      </>}
    </div>
    {frame ? <Evidence entities={frame.entities}/> : <p>{WORDS.manual.loading}</p>}
  </section>;
}

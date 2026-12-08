import { useLayoutEffect, useMemo, useRef } from "react";
import { ATTRIBUTES, GRAPH_ACTOR, STATES, graphWord } from "../../../src/world/vocab";
import { REVIEWED_CUP, cupGripOf, projectThree, resolveCupPlacements, type TwinEngine, type TwinEvidence } from "../twin";
import type { BoxSize } from "./fit";
import { AttributeChips, GraphChips, TraceInputChips } from "./GraphChips";
import type { HomeIndex } from "./home";
import type { Box } from "./labels";
import { isResidentSpatial, type SceneChange, type SceneRow } from "./scene-graph";
import { COMPACT_TWIN_WIDTH, placeChangeTag } from "./twin-change-layout";
import { twinSignalText, type TwinSignal } from "./twin-signals";

const furnitureTypes = new Map([
  ["couch","sofa"], ["chair","dining_chair"], ["refrigerator","fridge"], ["sink","sink_counter"],
]);
const attributeNames = new Map(Object.entries(ATTRIBUTES).map(([key, attribute]) => [key, attribute.label]));
const stateNames = new Map(Object.entries(STATES).map(([key, state]) => [key, state.label]));
const kind = (name: string) => name.replace(/_\d+$/, "");
const text = (name: string) => graphWord(kind(name));
const relationText = (relation: string) => stateNames.get(relation) ?? graphWord(relation);
const isResident = (id: string) => kind(id) === "person";
const cupId = (id: string) => id === "cup" ? REVIEWED_CUP : id;
const handRelation = (row: SceneRow) => row.relation === "holding" || row.relation === "mouth_on";

type WorldPoint = NonNullable<ReturnType<TwinEngine["anchor"]>>;
type Annotation = {key: string; text: string; source?: string; at: number} & (
  {kind: "observed-person" | "observed-screen" | "scene"; row: SceneRow} |
  {kind: TwinSignal["kind"]; signal: TwinSignal}
);

const screenVision = (row: SceneRow) => row.attribute?.name === "vision" && kind(row.attribute.node) === "tv";

function ChangeChips({entry}: {entry: Annotation}) {
  if ("row" in entry) {
    const {attribute, subject, relation, object} = entry.row;
    return attribute ? <AttributeChips {...attribute} /> : <GraphChips subject={subject} relation={relation} object={object} />;
  }
  const {signal} = entry;
  if (signal.kind === "power") return <AttributeChips node={signal.device} name="power" value={signal.power} />;
  if (signal.kind === "device-command")
    return <GraphChips subject="act" relation={signal.power === "on" ? "turn_on" : "turn_off"} object={signal.device} />;
  return <TraceInputChips input={{tokens:[{kind:"entity",value:signal.device},{kind:"action",value:"remote_sent"}]}} />;
}

/** cloidCup: the cup in the robot's grip, if any. The camera holder's hold on it is the robot's. */
function observedText(row: SceneRow, cloidCup: string | null) {
  const object = text(row.object);
  if (row.relation === "standing_at" && isResident(row.subject)) {
    if (kind(row.object) === "floor") return "바닥에 서 있다";
    return object ? `${object} 옆에 서 있다` : "서 있다";
  }
  if (isResidentSpatial(row)) {
    if (row.relation === "walking") return relationText(row.relation);
    return [object && `${object}에`, relationText(row.relation)].filter(Boolean).join(" ");
  }
  if (row.attribute) {
    const {node, name, value} = row.attribute;
    const attribute = screenVision(row) ? "화면" : attributeNames.get(name) ?? name;
    return [text(node),attribute,text(value)].join(" ");
  }
  const subject = cloidCup && row.subject === GRAPH_ACTOR.id && handRelation(row) && cupId(row.object) === cupId(cloidCup)
    ? "CLOiD" : text(row.subject);
  return [subject,object,relationText(row.relation)].filter(Boolean).join(" ");
}

function resolveAnchor(row: SceneRow, engine: TwinEngine, home: HomeIndex, cups: ReturnType<typeof resolveCupPlacements>,
  resident: WorldPoint | null)
  : {id: string; at: WorldPoint} | null {
  const {subject, object} = row;
  const relevantCup = [subject, object].find(id => kind(id) === "cup");
  if (relevantCup) {
    const id = cupId(relevantCup);
    const restRelation = row.relation === "placed_on" || row.relation === "inside";
    const support = furnitureTypes.get(kind(object)) ?? kind(object);
    const located = cups.find(({cup}) => {
      if (cupId(cup.subject) !== id) return false;
      if (handRelation(row)) return "holder" in cup && (subject === GRAPH_ACTOR.id ? cup.holder === "cloid"
        : isResident(subject) && cup.holder === "resident");
      return !restRelation || !("holder" in cup) && (cup.support === support || cup.id === object);
    });
    const at = located && engine.cupRimAnchor(located.cup.subject);
    return at ? {id:located.cup.subject,at} : null;
  }
  if (isResident(subject)) return resident ? {id:subject,at:resident} : null;
  const id = row.attribute?.node ?? (subject === GRAPH_ACTOR.id ? object : subject);
  if (!id) return null;
  const type = furnitureTypes.get(kind(id)) ?? kind(id);
  const room = row.place === "living_room" ? "living" : row.place;
  const matches = [...home.objects].filter(([key,o]) => key === id || o.type === type && (!room || home.roomOf(key) === room));
  const known = matches.find(([key]) => key === id) ?? (matches.length === 1 ? matches[0] : undefined);
  if (!known) return null;
  const at = engine.anchor(known[0], known[1].type === "tv" ? "screen-top" : "object");
  return at ? {id:known[0],at} : null;
}

function faceBox(camera: TwinEngine["camera"], box: BoxSize, crown: WorldPoint): Box {
  const [x,y,z] = crown;
  const top = projectThree(camera,box,crown);
  const chin = projectThree(camera,box,[x,y-.23,z]);
  const across = projectThree(camera,box,[x+.12,y,z]);
  const depth = projectThree(camera,box,[x,y,z+.12]);
  const width = Math.hypot(across.x-top.x,depth.x-top.x);
  const pitch = Math.hypot(across.y-top.y,depth.y-top.y);
  return {
    x0:Math.min(top.x,chin.x)-width-3, x1:Math.max(top.x,chin.x)+width+3,
    y0:top.y-3, y1:Math.max(top.y,chin.y)+pitch+3,
  };
}

export function TwinChanges({changes, signals, engine, evidence, home, box}: {
  changes: readonly SceneChange[];
  signals?: readonly TwinSignal[];
  engine: TwinEngine;
  evidence: TwinEvidence | null;
  home: HomeIndex;
  box: BoxSize;
}) {

  const overlay = useRef<HTMLDivElement>(null);
  const held = evidence && cupGripOf(evidence);
  const cloidCup = held?.grip.holder === "cloid" ? held.subject : null;
  const annotated = useMemo(() => {
    const signalTags = (signals ?? []).map((signal): Annotation => ({
      ...twinSignalText(signal), kind:signal.kind, key:signal.key, at:signal.at, signal,
    }));
    const observations = changes.filter(({row}) => row.attribute?.name !== "place").map(({row,since}): Annotation => ({
      kind:isResidentSpatial(row) ? "observed-person" : screenVision(row) ? "observed-screen" : "scene",
      key:row.key, at:since, row, text:observedText(row,cloidCup), ...(screenVision(row) ? {source:"화면 관측"} : {}),
    }));
    const screenTags = observations.filter(tag => tag.kind === "observed-screen").sort((a,b) => b.at-a.at);
    const priority = (tag: Annotation) => box.width <= COMPACT_TWIN_WIDTH && "row" in tag && handRelation(tag.row) ? 0
      : tag.kind === "observed-person" ? 1 : 2;
    const sceneTags = observations.filter(tag => tag.kind !== "observed-screen").sort((a,b) => priority(a)-priority(b));
    return [...signalTags, ...screenTags, ...sceneTags];
  }, [changes, signals, cloidCup, box.width]);

  useLayoutEffect(() => {
    const layer = overlay.current;
    if (!layer || !annotated.length) return;
    const tags = [...layer.querySelectorAll<HTMLElement>("[data-twin-change]")];
    const lines = [...layer.querySelectorAll<SVGLineElement>("[data-change-leader]")];
    const dots = [...layer.querySelectorAll<SVGCircleElement>("[data-change-point]")];
    const boards = layer.closest(".monitor-twin");
    const draw = () => {
      const camera = engine.camera;
      if (!camera) return;
      const area = layer.getBoundingClientRect();
      const blocked = [...boards?.querySelectorAll(".monitor-vision, [data-trace-mark]") ?? []]
        .map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({x0:rect.left-area.left-4,y0:rect.top-area.top-4,x1:rect.right-area.left+4,y1:rect.bottom-area.top+4}));
      const sizes = tags.map(tag => tag.getBoundingClientRect());
      const taken: Box[] = [...blocked];
      const anchors = new Set<string>();
      const cups = evidence ? resolveCupPlacements(engine,evidence) : [];
      const resident = engine.residentAnchor?.() ?? null;
      const uncovered = resident ? [faceBox(camera,box,resident)] : [];
      const resolved = annotated.map((entry, i) => {
        const tag = tags[i];
        const line = lines[i];
        const dot = dots[i];
        if (!tag || !line || !dot) return null;
        tag.style.visibility = line.style.visibility = dot.style.visibility = "hidden";
        delete tag.dataset.anchor;
        if ("row" in entry) return {entry,i,located:resolveAnchor(entry.row,engine,home,cups,resident)};
        const id = entry.kind === "power" ? entry.signal.device : "cloid";
        const at = entry.kind === "power" ? engine.anchor(id,"screen-top") : engine.cloidAnchor();
        return {entry,i,located:at ? {id,at} : null};
      });
      const laterScreen = new Map<string,number>();
      for (const item of resolved) {
        if (item?.entry.kind === "observed-screen" && item.located)
          laterScreen.set(item.located.id,Math.max(item.entry.at,laterScreen.get(item.located.id) ?? -Infinity));
      }
      const projected = resolved.flatMap(item => {
        if (!item?.located) return [];
        if (item.entry.kind === "power" && (laterScreen.get(item.located.id) ?? -Infinity) > item.entry.at) return [];
        return [{...item, located:item.located, point:projectThree(camera,box,item.located.at)}];
      });
      for (const item of projected) {
        if (anchors.size >= 2) break;
        const {i, located} = item;
        const anchorKey = isResident(located.id) ? "person" : located.id;
        if (anchors.has(anchorKey)) continue;
        const tag = tags[i];
        const line = lines[i];
        const dot = dots[i];
        const size = sizes[i];
        if (!tag || !line || !dot || !size?.width || !size.height) continue;
        const p = item.point;
        const neighbors = projected.filter(other => other.located.id !== located.id).map(other => other.point);
        const position = placeChangeTag(p,{width:size.width,height:size.height},box,taken,neighbors,uncovered);
        if (!position) continue;
        anchors.add(anchorKey);
        taken.push({x0:position.x0-6,y0:position.y0-6,x1:position.x1+6,y1:position.y1+6});
        tag.dataset.anchor = located.id;
        tag.style.transform = `translate(${position.x0}px,${position.y0}px)`;
        line.setAttribute("x1",String(p.x));
        line.setAttribute("y1",String(p.y));
        line.setAttribute("x2",String(position.tip.x));
        line.setAttribute("y2",String(position.tip.y));
        dot.setAttribute("cx",String(p.x));
        dot.setAttribute("cy",String(p.y));
        tag.style.visibility = line.style.visibility = dot.style.visibility = "visible";
      }
    };
    draw();
    return engine.onDraw?.(draw);
  }, [annotated, engine, evidence, home, box]);

  if (!annotated.length) return null;
  return <div ref={overlay} className="pointer-events-none absolute inset-0 z-[9] overflow-hidden">
    <svg aria-hidden="true" className="absolute inset-0 size-full">
      {annotated.map(({key}) => <g key={key}>
        <line data-change-leader className="twin-change-leader" />
        <circle data-change-point className="twin-change-point" r="3" />
      </g>)}
    </svg>
    {annotated.map(entry => <div key={entry.key} data-twin-change={entry.key} data-twin-kind={entry.kind} className="twin-change-tag">
      <ChangeChips entry={entry} />
      <span className="twin-change-caption">
        <span className="twin-change-description">{entry.text}</span>
        {entry.source && <span className="twin-change-source">{entry.source}</span>}
      </span>
    </div>)}
  </div>;
}

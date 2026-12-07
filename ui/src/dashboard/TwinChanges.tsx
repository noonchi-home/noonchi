import { useLayoutEffect, useRef } from "react";
import { ATTRIBUTES, GRAPH_ACTOR, STATES, graphWord } from "../../../src/world/vocab";
import type { TwinEngine } from "../twin";
import { resolveCupPlacements } from "../twin/3d/cup-placement";
import type { TwinEvidence } from "../twin/3d/observations";
import { projectThree } from "../twin/3d/view";
import type { BoxSize } from "./fit";
import { AttributeChips, GraphChips } from "./GraphChips";
import { evidenceSurface, type HomeIndex } from "./home";
import type { Box } from "./labels";
import type { SceneChange, SceneRow } from "./scene-graph";
import { placeChangeTag } from "./twin-change-layout";

const furnitureTypes = new Map([
  ["couch","sofa"], ["chair","dining_chair"], ["refrigerator","fridge"], ["sink","sink_counter"],
]);
const attributeNames = new Map(Object.entries(ATTRIBUTES).map(([key, attribute]) => [key, attribute.label]));
const stateNames = new Map(Object.entries(STATES).map(([key, state]) => [key, state.label]));
const kind = (name: string) => name.replace(/_\d+$/, "");
const text = (name: string) => graphWord(kind(name));
const relationText = (relation: string) => stateNames.get(relation) ?? graphWord(relation);
const isResident = (id: string) => id === "person" || id === "person_1";
type WorldPoint = NonNullable<ReturnType<TwinEngine["anchor"]>>;

function resolveAnchor(row: SceneRow, engine: TwinEngine, home: HomeIndex,
  cups: ReturnType<typeof resolveCupPlacements>): {id: string; at: WorldPoint} | null {
  const {subject, object, attribute} = row;
  const relevantCup = [subject, object].find(id => kind(id) === "cup");
  if (relevantCup) {
    const handRelation = row.relation === "holding" || row.relation === "mouth_on";
    const restRelation = row.relation === "placed_on" || row.relation === "inside";
    const support = furnitureTypes.get(kind(object)) ?? kind(object);
    const located = cups.find(({cup}) => {
      if (cup.subject !== relevantCup && !(cup.subject === "cup_1" && relevantCup === "cup")) return false;
      if (handRelation) return "holder" in cup && (subject === GRAPH_ACTOR.id ? cup.holder === "cloid"
        : isResident(subject) && cup.holder === "resident");
      return !restRelation || !("holder" in cup) && (cup.support === support || cup.id === object);
    });
    if (located) {
      const [x, height, z] = located.at;
      return {id:relevantCup, at:[x, height+.096, z]};
    }
    if (isResident(subject) && (handRelation || row.relation === "stirring")) {
      const at = engine.residentAnchor?.();
      if (at) return {id:subject, at};
    }
    return null;
  }
  if (isResident(subject) && attribute?.name !== "place") {
    const at = engine.residentAnchor?.();
    return at ? {id:subject, at} : null;
  }
  if (attribute?.name === "place") {
    const id = attribute.value === "living_room" ? "living" : attribute.value;
    const room = home.rooms.find(room => room.id === id || room.label === text(attribute.value));
    if (room) {
      const [x,z] = room.polygon.reduce(([x,z],[px,pz]) => [x+px/room.polygon.length,z+pz/room.polygon.length], [0,0]);
      return {id:room.id, at:[x,room.floor,z]};
    }
  }
  const id = subject === GRAPH_ACTOR.id ? object : subject;
  if (!id) return null;
  const type = furnitureTypes.get(kind(id)) ?? kind(id);
  const room = row.place === "living_room" ? "living" : row.place;
  const matches = [...home.objects].filter(([key,o]) => key === id || o.type === type && (!room || home.roomOf(key) === room));
  const known = matches.find(([key]) => key === id) ?? (matches.length === 1 ? matches[0] : undefined);
  if (!known) return null;
  const at = engine.anchor(known[0], evidenceSurface(known[1].type));
  return at ? {id:known[0],at} : null;
}

export function TwinChanges({changes, engine, evidence, home, box}: {
  changes: readonly SceneChange[];
  engine: TwinEngine;
  evidence: TwinEvidence | null;
  home: HomeIndex;
  box: BoxSize;
}) {
  const overlay = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const layer = overlay.current;
    if (!layer || !changes.length) return;
    const tags = [...layer.querySelectorAll<HTMLElement>("[data-twin-change]")];
    const lines = [...layer.querySelectorAll<SVGLineElement>("[data-change-leader]")];
    if (tags.length !== changes.length || lines.length !== changes.length) return;
    const boards = layer.closest(".monitor-twin");
    const draw = () => {
      const camera = engine.camera;
      if (!camera) return;
      const area = layer.getBoundingClientRect();
      const vision = [...boards?.querySelectorAll(".monitor-vision, [data-trace-mark]") ?? []]
        .map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({x0:rect.left-area.left-4,y0:rect.top-area.top-4,x1:rect.right-area.left+4,y1:rect.bottom-area.top+4}));
      const sizes = tags.map(tag => tag.getBoundingClientRect());
      const taken: Box[] = [...vision];
      const anchors = new Set<string>();
      const cups = evidence ? resolveCupPlacements(engine,evidence) : [];
      changes.forEach(({row}, i) => {
        const tag = tags[i];
        const line = lines[i];
        const size = sizes[i];
        if (!tag || !line || !size) return;
        const located = anchors.size < 2 ? resolveAnchor(row,engine,home,cups) : null;
        const p = located ? projectThree(camera,box,located.at) : null;
        const {width, height} = size;
        const position = located && p && width > 0 && height > 0 && !anchors.has(located.id)
          ? placeChangeTag(p,{width,height},box,taken) : null;
        tag.style.visibility = position ? "visible" : "hidden";
        line.style.visibility = position ? "visible" : "hidden";
        if (!located || !p || !position) {
          delete tag.dataset.anchor;
          return;
        }
        anchors.add(located.id);
        taken.push({x0:position.x0-6,y0:position.y0-6,x1:position.x1+6,y1:position.y1+6});
        tag.dataset.anchor = located.id;
        tag.style.transform = `translate(${position.x0}px,${position.y0}px)`;
        line.setAttribute("x1",String(p.x));
        line.setAttribute("y1",String(p.y));
        line.setAttribute("x2",String(Math.max(position.x0,Math.min(position.x1,p.x))));
        line.setAttribute("y2",String(Math.max(position.y0,Math.min(position.y1,p.y))));
      });
    };
    draw();
    return engine.onDraw?.(draw);
  }, [changes, engine, evidence, home, box]);

  if (!changes.length) return null;
  return <div ref={overlay} className="pointer-events-none absolute inset-0 z-[9] overflow-hidden">
    <svg aria-hidden="true" className="absolute inset-0 size-full">
      {changes.map(({row}) => <line key={row.key} data-change-leader className="twin-change-leader" />)}
    </svg>
    {changes.map(({row}) => <div key={row.key} data-twin-change={row.key} className="twin-change-tag">
      {row.attribute ? <AttributeChips node={text(row.attribute.node)} name={attributeNames.get(row.attribute.name) ?? row.attribute.name} value={text(row.attribute.value)} />
        : <GraphChips subject={text(row.subject)} relation={relationText(row.relation)} object={text(row.object)} />}
    </div>)}
  </div>;
}

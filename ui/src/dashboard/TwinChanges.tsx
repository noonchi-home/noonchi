import { useLayoutEffect, useMemo, useRef } from "react";
import { ATTRIBUTES, GRAPH_ACTOR, STATES, graphWord } from "../../../src/world/vocab";
import type { TwinEngine } from "../twin";
import { REVIEWED_CUP, resolveCupPlacements, reviewedCupGrip } from "../twin/3d/cup-placement";
import type { ResidentPlacement } from "../twin/3d/resident";
import { take09ResidentTrack } from "../twin/3d/resident-replay";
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
const cupId = (id: string) => id === "cup" ? REVIEWED_CUP : id;
const handRelation = (row: SceneRow) => row.relation === "holding" || row.relation === "mouth_on";

function contradictsPosture(relation: string, pose: ResidentPlacement["kind"] | undefined) {
  if (pose === "seated" || pose === "sitting") return relation === "standing_at" || relation === "lying_on";
  if (pose === "standing" || pose === "walking" || pose === "rising") return relation === "sitting_on" || relation === "lying_on";
  return false;
}
type WorldPoint = NonNullable<ReturnType<TwinEngine["anchor"]>>;

function resolveAnchor(row: SceneRow, engine: TwinEngine, home: HomeIndex, cups: ReturnType<typeof resolveCupPlacements>,
  pose: ResidentPlacement["kind"] | undefined): {id: string; at: WorldPoint} | null {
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
    if (!located) return null;
    const [x, height, z] = located.at;
    return {id, at:[x, height+.096, z]};
  }
  if (isResident(subject)) {
    if (contradictsPosture(row.relation,pose)) return null;
    const at = engine.residentAnchor?.();
    return at ? {id:"person_1", at} : null;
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
  const annotated = useMemo(() => changes.filter(({row}) => row.attribute?.name !== "place"), [changes]);
  const replay = evidence?.residentReplay;
  const track = useMemo(() => replay ? take09ResidentTrack(engine,replay) : null, [engine,replay?.home,replay?.film]);
  const pose = replay && track ? track(replay.ms).placement?.kind : undefined;
  const cloidGrip = evidence && reviewedCupGrip(evidence)?.holder === "cloid";
  const subjectName = (row: SceneRow) => cloidGrip && row.subject === GRAPH_ACTOR.id && handRelation(row) && cupId(row.object) === REVIEWED_CUP
    ? "CLOiD" : text(row.subject);

  useLayoutEffect(() => {
    const layer = overlay.current;
    if (!layer || !annotated.length) return;
    const tags = [...layer.querySelectorAll<HTMLElement>("[data-twin-change]")];
    const lines = [...layer.querySelectorAll<SVGLineElement>("[data-change-leader]")];
    if (tags.length !== annotated.length || lines.length !== annotated.length) return;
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
      annotated.forEach(({row}, i) => {
        const tag = tags[i];
        const line = lines[i];
        const size = sizes[i];
        if (!tag || !line || !size) return;
        const located = anchors.size < 2 ? resolveAnchor(row,engine,home,cups,pose) : null;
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
  }, [annotated, engine, evidence, home, box, pose]);

  if (!annotated.length) return null;
  return <div ref={overlay} className="pointer-events-none absolute inset-0 z-[9] overflow-hidden">
    <svg aria-hidden="true" className="absolute inset-0 size-full">
      {annotated.map(({row}) => <line key={row.key} data-change-leader className="twin-change-leader" />)}
    </svg>
    {annotated.map(({row}) => <div key={row.key} data-twin-change={row.key} className="twin-change-tag">
      {row.attribute ? <AttributeChips node={text(row.attribute.node)} name={attributeNames.get(row.attribute.name) ?? row.attribute.name} value={text(row.attribute.value)} />
        : <GraphChips subject={subjectName(row)} relation={relationText(row.relation)} object={text(row.object)} />}
    </div>)}
  </div>;
}

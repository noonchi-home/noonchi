import { Box3 } from "three";
import type { XZ } from "../../../src/contract/plan";
import { mapProjection, planToPixel, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, type Bounds, type Camera, type Px } from "./camera";
import type { BoxSize } from "./fit";
import type { HomeIndex } from "./home";
import { COMPACT_TWIN_WIDTH } from "./twin-change-layout";
import { visionPanelSize } from "./vision-panel";

export const ACTIVITY_CAMERA_MS = 640;

type Bearing = Required<Pick<MapCamera,"azimuth"|"elevation">>;
type Area = "living" | "dining" | "kitchen";
const STATIONS: Record<Area,{view:Bearing; work?:Bearing; margin:number}> = {
  living: {view:{azimuth:145,elevation:51},margin:.85},
  dining: {view:{azimuth:-125,elevation:46},work:{azimuth:-110,elevation:59},margin:.48},
  kitchen: {view:{azimuth:-12,elevation:64},margin:.50},
};
const SUBJECTS: Readonly<Record<string,Area>> = {
  sofa:"living", tv:"living", armchair:"living", coffee_table:"living",
  dining_table:"dining", sink_counter:"kitchen",
};
const CUES: Readonly<Record<string,Area>> = {
  ...SUBJECTS, tv_stand:"living", dining_chair:"dining", fridge:"kitchen", counter:"kitchen", induction_counter:"kitchen",
};
const TRANSIT: Bearing = {azimuth:-81,elevation:55};

interface ActivityFurniture {
  shared: Bounds | null;
  areas: ReadonlyMap<Area,Box3>;
  living: readonly Box3[];
  cues: ReadonlyMap<string,Area>;
}

function projectBox(view: OrthoCamera, min: readonly [number, number, number], max: readonly [number, number, number]): Px[] {
  const points: Px[] = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
    points.push(planToPixel(view, [x, z], y));
  }
  return points;
}

export function activityFurniture(view: OrthoCamera, home: HomeIndex, engine: Pick<TwinEngine, "find"> | null): ActivityFurniture {
  const areas = new Map<Area,Box3>();
  const living: Box3[] = [];
  const cues = new Map<string,Area>();
  for (const [id, object] of home.objects) {
    if (!object.type) continue;
    const area = CUES[object.type];
    if (!area || (area === "living" && object.room && !object.room.startsWith("living"))) continue;
    cues.set(id,area);
    if (!SUBJECTS[object.type]) continue;
    const mesh = engine?.find(id);
    const [x, z] = object.position;
    const bounds = mesh ? new Box3().setFromObject(mesh) : new Box3();
    if (bounds.isEmpty()) {
      const radius = area === "living" ? 1 : .75;
      bounds.min.set(x-radius,0,z-radius);
      bounds.max.set(x+radius,1.25,z+radius);
    }
    if (area === "living") {
      if (object.type === "sofa" || object.type === "armchair") bounds.max.y = Math.max(1.65,bounds.max.y);
      living.push(bounds.clone());
    }
    const combined = areas.get(area);
    if (combined) combined.union(bounds);
    else areas.set(area,bounds);
  }
  for (const [area, bounds] of areas) {
    const margin = STATIONS[area].margin;
    bounds.min.set(bounds.min.x - margin, Math.min(0,bounds.min.y), bounds.min.z - margin);
    bounds.max.set(bounds.max.x + margin, Math.max(1.9,bounds.max.y), bounds.max.z + margin);
  }
  const shared = boundsOf([...areas.values()].flatMap(bounds => projectBox(view,bounds.min.toArray(),bounds.max.toArray())));
  return {areas, living, cues, shared: shared ?? livedOf(home.shapes)};
}

function areaAt(furniture: ActivityFurniture | null, point?: Readonly<XZ> | null): Area | undefined {
  if (!furniture || !point) return;
  const [x,z] = point;
  let nearest: Area | undefined;
  let distance = 1;
  for (const [area,{min,max}] of furniture.areas) {
    const di = Math.hypot(Math.max(0,min.x - x,x - max.x), Math.max(0,min.z - z,z - max.z));
    if (di >= distance) continue;
    nearest = area;
    distance = di;
  }
  return nearest;
}

function livingCamera(box: BoxSize, bearing: Bearing, subjects: readonly Bounds[], robot: Bounds | null): Camera | null {
  const items = robot ? [...subjects,robot] : subjects;
  const frame = boundsOf(items.flatMap(({x0,y0,x1,y1}) => [[x0,y0],[x1,y1]] satisfies Px[]));
  if (!frame) return null;
  const vision = visionPanelSize(box);
  const padding = 24;
  const right = box.width - padding;
  const bottom = box.height - padding;
  const insetRight = vision.width + 24;
  const insetBottom = vision.height + 24 + (box.width <= COMPACT_TWIN_WIDTH ? 46 : 0);
  const headroom = robot ? 46 : 0;
  const scale = Math.min(2.35,(right-padding)/(frame.x1-frame.x0),
    (bottom-padding-headroom)/(frame.y1-frame.y0), ...items.map(item => Math.max(
      (right-insetRight)/(frame.x1-item.x0), (bottom-insetBottom)/(frame.y1-item.y0),
    )));
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const maxX = right - frame.x1*scale;
  const maxY = bottom - frame.y1*scale;
  const centerX = Math.max(padding-frame.x0*scale,box.width/2-(frame.x0+frame.x1)*scale/2);
  const centerY = Math.max(padding+headroom-frame.y0*scale,box.height/2-(frame.y0+frame.y1)*scale/2);
  const choices = [centerX, ...items.map(item => insetRight-item.x0*scale)];
  let x = maxX, y = maxY, nearest = Infinity;
  for (const choice of choices) {
    const left = Math.max(centerX,choice);
    if (left > maxX + .01) continue;
    const top = Math.max(centerY, ...items.filter(item => left + item.x0*scale < insetRight - .01)
      .map(item => insetBottom - item.y0*scale));
    if (top > maxY + .01) continue;
    const distance = Math.hypot(left-centerX,top-centerY);
    if (distance >= nearest) continue;
    x = left;
    y = top;
    nearest = distance;
  }
  return {...bearing, cx:(box.width/2-x)/scale, cy:(box.height/2-y)/scale, scale};
}

export function cameraForActivity({view, box, furniture, focus, route, resident, robot, contextual = true, robotWorking = false}: {
  view: OrthoCamera;
  box: BoxSize;
  furniture: ActivityFurniture | null;
  focus: string | null;
  route: readonly XZ[];
  resident?: readonly [number, number] | null;
  robot?: readonly [number, number] | null;
  contextual?: boolean;
  robotWorking?: boolean;
}): Camera {
  const cue = focus ? furniture?.cues.get(focus) : undefined;
  const area = route.length > 1 || !contextual ? undefined
    : (robotWorking ? cue : undefined) ?? areaAt(furniture,resident) ?? cue ?? areaAt(furniture,robot);
  const frame = area ? furniture?.areas.get(area) : undefined;
  const station = area && frame ? STATIONS[area] : undefined;
  const viewAtStation = (robotWorking ? station?.work : undefined) ?? station?.view;
  const bearing = contextual ? route.length > 1 ? TRANSIT : viewAtStation : undefined;
  const oriented = bearing ? mapProjection(view,bearing) : view;
  if (area === "living" && bearing && furniture) {
    const subjects = furniture.living.flatMap(bounds => boundsOf(projectBox(oriented,bounds.min.toArray(),bounds.max.toArray())) ?? []);
    const actor = robot && (robotWorking || areaAt(furniture,robot) === "living")
      ? boundsOf(projectBox(oriented,[robot[0]-.5,0,robot[1]-.5],[robot[0]+.5,1.9,robot[1]+.5])) : null;
    const living = livingCamera(box,bearing,subjects,actor);
    if (living) return living;
  }
  const shared = !frame && (!contextual || route.length <= 1) ? furniture?.shared : null;
  const points = frame ? projectBox(oriented,frame.min.toArray(),frame.max.toArray())
    : shared ? [[shared.x0,shared.y0],[shared.x1,shared.y1]] satisfies Px[] : [];
  const actors = [...route, ...(robot ? [robot] : []), ...(!frame && resident ? [resident] : [])];
  for (const [x,z] of actors) points.push(...projectBox(oriented,[x-.55,0,z-.55],[x+.55,1.9,z+.55]));
  const detail = frame && area !== "living";
  const subject = atLeast(boundsOf(points), detail ? {w:280,h:210} : MIN_FOCUS);
  if (!subject) return {cx:view.width / 2, cy:view.height / 2, scale:Math.min(box.width / view.width, box.height / view.height)};

  const vision = visionPanelSize(box);
  const fit = (left: number, top: number) => {
    const width = Math.max(1, box.width - left - 16);
    const height = Math.max(1, box.height - top - 20);
    const scale = Math.min(width / (subject.x1 - subject.x0), height / (subject.y1 - subject.y0));
    return {left,top,width,height,scale};
  };
  const right = fit(vision.width + 28,20);
  const below = fit(16,vision.height + 28);
  const {left,top,width,height,scale:fitScale} = box.width >= 620 || right.scale >= below.scale ? right : below;
  const zoomLimit = detail ? robotWorking ? 3.3 : 2.1 : 1.5;
  const scale = Math.min(zoomLimit,fitScale);
  return {
    ...bearing,
    cx: (subject.x0 + subject.x1) / 2 + (box.width / 2 - left - width / 2) / scale,
    cy: (subject.y0 + subject.y1) / 2 + (box.height / 2 - top - height / 2) / scale,
    scale,
  };
}

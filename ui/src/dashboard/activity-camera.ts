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
/**
 * Every area is seen from the south side, within 80° of the route view, so the home keeps one way round and only turns a
 * little to bring an area closer. faced: there is floor all round the area, so the camera can stand across it from CLOiD
 * and look CLOiD in the eyes.
 */
const STATIONS: Record<Area,{view:Bearing; margin:number; faced?:boolean}> = {
  living: {view:{azimuth:-140,elevation:34},margin:.85},
  dining: {view:{azimuth:-110,elevation:34},margin:.48,faced:true},
  kitchen: {view:{azimuth:-60,elevation:34},margin:.50},
};
const SUBJECTS: Readonly<Record<string,Area>> = {
  sofa:"living", tv:"living", armchair:"living", coffee_table:"living",
  dining_table:"dining", sink_counter:"kitchen",
};
const CUES: Readonly<Record<string,Area>> = {
  ...SUBJECTS, tv_stand:"living", dining_chair:"dining", fridge:"kitchen", counter:"kitchen", induction_counter:"kitchen",
};
const TRANSIT: Bearing = {azimuth:-100,elevation:40};
/** The camera stands this far (deg) to one side of straight in front of CLOiD: from straight in front, a person across the table stands between the two. */
const FACING_SIDE_DEG = 35;
/** The area's own view is kept while it stands within this (deg) of straight in front of CLOiD: CLOiD's face is still turned to it. */
const FACING_KEEP_DEG = 40;
/** A bearing that follows CLOiD moves in steps (deg), so a small shift does not turn the camera. */
const BEARING_STEP_DEG = 15;
/** CLOiD has to stand at least this far (m) from the middle of the area for the area to have a far side from it. */
const FACING_MIN_M = .8;
/** The Vision panel and the gap round it reach this far (px) past the panel's own size from its corner of the twin. */
const VISION_REACH = 28;
/** What is going on leaves the middle of the twin only when it would be shown smaller than this share of its size beside the Vision panel. */
const MIDDLE_MIN = .8;
/** A route shot is at least this large (picture px) and is enlarged no further than ROUTE_ZOOM, so a short drive is not shown from close up. */
const ROUTE_FOCUS = {w:280,h:210};
const ROUTE_ZOOM = 2.4;
/** A resident within this distance (m) of the route is shown with it. Farther away, showing them shows rooms the route does not pass. */
const ROUTE_COMPANY_M = 1.5;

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

const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180;
/** The bearing of a camera that stands in plan direction [dx, dz] from what it looks at. */
const bearingOf = (dx: number, dz: number) => Math.atan2(-dz,dx) * 180 / Math.PI;
/**
 * Facing CLOiD across the area: the camera stands on the far side of the area from CLOiD, a little to one side, so CLOiD's eyes
 * and whoever is at the table are both in the shot. The side is the one nearer the route view, so the home turns little
 * between this shot and a drive. It does not follow the resident: that would turn the camera as they walk in.
 * Null when CLOiD stands in the middle of the area, or when the area's own view already looks CLOiD in the eyes.
 */
function facing(station: {view:Bearing}, frame: Box3, robot: readonly [number, number]): Bearing | null {
  const x = (frame.min.x + frame.max.x) / 2;
  const z = (frame.min.z + frame.max.z) / 2;
  if (Math.hypot(x - robot[0],z - robot[1]) < FACING_MIN_M) return null;
  const front = bearingOf(x - robot[0],z - robot[1]);
  if (Math.abs(wrap(station.view.azimuth - front)) <= FACING_KEEP_DEG) return null;
  const side = wrap(TRANSIT.azimuth - front) < 0 ? -1 : 1;
  return {...station.view, azimuth:wrap(Math.round((front + side * FACING_SIDE_DEG) / BEARING_STEP_DEG) * BEARING_STEP_DEG)};
}

/**
 * The largest scale at which the actors, with the subject in the middle of the screen, leave one top corner of the twin free:
 * the Vision panel takes the top-left or the top-right corner (vision-dock.ts). Below zero when no scale does.
 */
function cornerFree(box: BoxSize, subject: Bounds, actors: readonly Bounds[]): number {
  const vision = visionPanelSize(box);
  const x = (subject.x0 + subject.x1) / 2;
  const y = (subject.y0 + subject.y1) / 2;
  const roomX = box.width / 2 - vision.width - VISION_REACH;
  const roomY = box.height / 2 - vision.height - VISION_REACH;
  // An actor is clear of a corner when it stays inside the panel's edge on one axis: reach is how far it goes towards the corner.
  const free = (reachX: (actor: Bounds) => number) => Math.min(...actors.map(actor => Math.max(
    reachX(actor) > 0 ? roomX / reachX(actor) : Infinity, y > actor.y0 ? roomY / (y - actor.y0) : Infinity)));
  return Math.max(free(actor => x - actor.x0),free(actor => actor.x1 - x));
}

function besideRoute(route: readonly XZ[], [x,z]: readonly [number, number]): boolean {
  return route.some(([ax,az],index) => {
    const [bx,bz] = route[index + 1] ?? [ax,az];
    const length = (bx - ax) ** 2 + (bz - az) ** 2;
    const t = length ? Math.max(0,Math.min(1,((x - ax) * (bx - ax) + (z - az) * (bz - az)) / length)) : 0;
    return Math.hypot(x - ax - t * (bx - ax),z - az - t * (bz - az)) <= ROUTE_COMPANY_M;
  });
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
  const watched = station?.faced && frame && robot && !robotWorking ? facing(station,frame,robot) : null;
  const viewAtStation = watched ?? station?.view;
  const travelling = route.length > 1;
  // With nothing in particular going on, the whole home is seen the way a drive sees it.
  const bearing = contextual ? travelling ? TRANSIT : viewAtStation ?? TRANSIT : undefined;
  const oriented = bearing ? mapProjection(view,bearing) : view;
  if (area === "living" && bearing && furniture) {
    const subjects = furniture.living.flatMap(bounds => boundsOf(projectBox(oriented,bounds.min.toArray(),bounds.max.toArray())) ?? []);
    const actor = robot && (robotWorking || areaAt(furniture,robot) === "living")
      ? boundsOf(projectBox(oriented,[robot[0]-.5,0,robot[1]-.5],[robot[0]+.5,1.9,robot[1]+.5])) : null;
    const living = livingCamera(box,bearing,subjects,actor);
    if (living) return living;
  }
  // furniture.shared is measured from the home's own view; a turned view measures the areas again.
  const shared = frame || (contextual && route.length > 1) || !furniture ? null
    : bearing ? boundsOf([...furniture.areas.values()].flatMap(bounds => projectBox(oriented,bounds.min.toArray(),bounds.max.toArray())))
    : furniture.shared;
  // Where a route leads is shown with it. The living room is half the home, so there the route's end has to do.
  const destination = travelling && contextual && cue && cue !== "living" ? furniture?.areas.get(cue) : undefined;
  const points = frame ?? destination ? projectBox(oriented,(frame ?? destination)!.min.toArray(),(frame ?? destination)!.max.toArray())
    : shared ? [[shared.x0,shared.y0],[shared.x1,shared.y1]] satisfies Px[] : [];
  const company = !frame && resident && (!travelling || besideRoute(route,resident)) ? [resident] : [];
  const actors = [...route, ...(robot ? [robot] : []), ...company];
  const standing = ([x,z]: readonly [number, number]) => projectBox(oriented,[x-.55,0,z-.55],[x+.55,1.9,z+.55]);
  for (const actor of actors) points.push(...standing(actor));
  const detail = frame && area !== "living";
  const closeRoute = travelling && contextual;
  const subject = atLeast(boundsOf(points), detail ? {w:280,h:210} : closeRoute ? ROUTE_FOCUS : MIN_FOCUS);
  if (!subject) return {cx:view.width / 2, cy:view.height / 2, scale:Math.min(box.width / view.width, box.height / view.height)};

  // The resident an area shot holds is not one of its points (the area's margin takes them in), but stays clear of the Vision panel too.
  const held = frame && resident ? boundsOf(standing(resident)) : null;
  const inShot = held && (held.x0 + held.x1) / 2 > subject.x0 && (held.x0 + held.x1) / 2 < subject.x1 &&
    (held.y0 + held.y1) / 2 > subject.y0 && (held.y0 + held.y1) / 2 < subject.y1;
  const seenOf = (list: readonly (readonly [number, number])[]) =>
    [...list.flatMap(actor => boundsOf(standing(actor)) ?? []), ...(held && inShot ? [held] : [])];
  const seen = seenOf(actors);

  const vision = visionPanelSize(box);
  const fit = (left: number, top: number) => {
    const width = Math.max(1, box.width - left - 16);
    const height = Math.max(1, box.height - top - 20);
    const scale = Math.min(width / (subject.x1 - subject.x0), height / (subject.y1 - subject.y0));
    return {left,top,width,height,scale};
  };
  const whole = fit(16,20);
  const right = fit(vision.width + VISION_REACH,20);
  const below = fit(16,vision.height + VISION_REACH);
  // A route is often wide and low: it gets the full width below the Vision panel when that shows it larger.
  const beside = (box.width >= 620 && !travelling) || right.scale >= below.scale ? right : below;
  const zoomLimit = detail ? robotWorking ? 3.3 : 2.1 : closeRoute ? ROUTE_ZOOM : 1.5;
  // What is going on belongs in the middle of the twin, with the Vision panel in whichever top corner the actors leave free.
  // It goes beside the panel only where that would show it much smaller: a narrow twin, where the panel takes most of the top.
  const offCentre = Math.min(zoomLimit,beside.scale);
  const clearOf = (actors: readonly Bounds[]) => Math.min(zoomLimit,whole.scale,cornerFree(box,subject,actors));
  const clearOfAll = clearOf(seen);
  // A drive that does not fit in the middle clear of the panel stays in the middle all the same, with the corner kept free of
  // CLOiD where it starts and ends only: the line between may pass under the panel, which moves off CLOiD as it drives by
  // (vision-dock.ts). Put beside the panel, a long drive left the unused rooms filling the rest of the twin (09 at 80 s).
  const middle = travelling && clearOfAll < offCentre * MIDDLE_MIN ? clearOf(seenOf([route[0]!,route.at(-1)!,...company])) : clearOfAll;
  const centred = middle >= offCentre * MIDDLE_MIN;
  const {left,top,width,height} = centred ? whole : beside;
  const scale = centred ? middle : offCentre;
  return {
    ...bearing,
    cx: (subject.x0 + subject.x1) / 2 + (box.width / 2 - left - width / 2) / scale,
    cy: (subject.y0 + subject.y1) / 2 + (box.height / 2 - top - height / 2) / scale,
    scale,
  };
}

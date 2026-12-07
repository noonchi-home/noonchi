import { Box3 } from "three";
import type { XZ } from "../../../src/contract/plan";
import { mapProjection, planToPixel, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, type Bounds, type Camera, type Px } from "./camera";
import type { BoxSize } from "./fit";
import type { HomeIndex } from "./home";

export const ACTIVITY_CAMERA_MS = 640;

type Bearing = Required<Pick<MapCamera,"azimuth"|"elevation">>;
type Station = {view:Bearing; work?:Bearing};
const STATIONS: Readonly<Record<string,Station>> = {
  dining_table: {view:{azimuth:-125,elevation:48},work:{azimuth:-110,elevation:66}},
  sofa: {view:{azimuth:-42,elevation:44}},
  sink_counter: {view:{azimuth:-12,elevation:72}},
};
const TRANSIT: Bearing = {azimuth:-81,elevation:55};

interface ActivityFurniture {
  shared: Bounds | null;
  objects: ReadonlyMap<string,{bounds:Box3;station:Station}>;
}

function projectBox(view: OrthoCamera, min: readonly [number, number, number], max: readonly [number, number, number]): Px[] {
  const points: Px[] = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
    points.push(planToPixel(view, [x, z], y));
  }
  return points;
}

export function activityFurniture(view: OrthoCamera, home: HomeIndex, engine: Pick<TwinEngine, "find"> | null): ActivityFurniture {
  const objects = new Map<string,{bounds:Box3;station:Station}>();
  for (const [id, object] of home.objects) {
    const station = object.type && STATIONS[object.type];
    if (!station) continue;
    const mesh = engine?.find(id);
    const [x, z] = object.position;
    const bounds = mesh ? new Box3().setFromObject(mesh) : new Box3();
    if (bounds.isEmpty()) {
      bounds.min.set(x-1,0,z-1);
      bounds.max.set(x+1,1.2,z+1);
    } else bounds.expandByScalar(.35);
    objects.set(id,{station,bounds});
  }
  const shared = boundsOf([...objects.values()].flatMap(({bounds}) => projectBox(view,bounds.min.toArray(),bounds.max.toArray())));
  return {objects, shared: shared ?? livedOf(home.shapes)};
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
  const close = focus ? furniture?.objects.get(focus) : undefined;
  const station = close?.station;
  const viewAtStation = (robotWorking ? station?.work : undefined) ?? station?.view;
  const bearing = contextual ? route.length > 1 ? TRANSIT : viewAtStation : undefined;
  const oriented = bearing ? mapProjection(view,bearing) : view;
  const shared = !close && (!contextual || route.length <= 1) ? furniture?.shared : null;
  const points = close ? projectBox(oriented,close.bounds.min.toArray(),close.bounds.max.toArray())
    : shared ? [[shared.x0,shared.y0],[shared.x1,shared.y1]] satisfies Px[] : [];
  for (const [x, z] of route) points.push(...projectBox(oriented, [x - .45, 0, z - .45], [x + .45, 1.9, z + .45]));
  if (robot) {
    const [x, z] = robot;
    points.push(...projectBox(oriented, [x - .45, 0, z - .45], [x + .45, 1.9, z + .45]));
  }
  if (resident) {
    const [x, z] = resident;
    points.push(...projectBox(oriented, [x - .55, 0, z - .55], [x + .55, 1.9, z + .55]));
  }
  const detail = close && route.length === 0;
  const subject = atLeast(boundsOf(points), detail ? {w:280,h:210} : MIN_FOCUS);
  if (!subject) return {cx:view.width / 2, cy:view.height / 2, scale:Math.min(box.width / view.width, box.height / view.height)};

  // Keep the same clearance as the Vision overlay in monitor-mascot.css.
  const visionWidth = Math.min(212, Math.max(110, box.width * .24));
  const left = box.width >= 620 ? visionWidth + 28 : 16;
  const top = box.width >= 620 ? 20 : visionWidth * 9 / 16 + 28;
  const width = Math.max(1, box.width - left - 16);
  const height = Math.max(1, box.height - top - 20);
  const zoomLimit = detail ? robotWorking ? 3.3 : 2.3 : 1.5;
  const scale = Math.min(zoomLimit, width / (subject.x1 - subject.x0), height / (subject.y1 - subject.y0));
  return {
    ...bearing,
    cx: (subject.x0 + subject.x1) / 2 + (box.width / 2 - left - width / 2) / scale,
    cy: (subject.y0 + subject.y1) / 2 + (box.height / 2 - top - height / 2) / scale,
    scale,
  };
}

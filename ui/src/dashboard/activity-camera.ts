import { Box3 } from "three";
import type { XZ } from "../../../src/contract/plan";
import { planToPixel, type OrthoCamera, type TwinEngine } from "../twin";
import { atLeast, boundsOf, livedOf, MIN_FOCUS, type Bounds, type Camera, type Px } from "./camera";
import type { BoxSize } from "./fit";
import type { HomeIndex } from "./home";

export const ACTIVITY_CAMERA_MS = 640;

const FURNITURE = new Set(["dining_table", "sofa", "sink_counter"]);

interface ActivityFurniture {
  shared: Bounds | null;
  objects: ReadonlyMap<string, Bounds>;
}

function projectBox(view: OrthoCamera, min: readonly [number, number, number], max: readonly [number, number, number]): Px[] {
  const points: Px[] = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
    points.push(planToPixel(view, [x, z], y));
  }
  return points;
}

export function activityFurniture(view: OrthoCamera, home: HomeIndex, engine: Pick<TwinEngine, "find"> | null): ActivityFurniture {
  const objects = new Map<string, Bounds>();
  for (const [id, object] of home.objects) {
    if (!object.type || !FURNITURE.has(object.type)) continue;
    const mesh = engine?.find(id);
    const bounds = mesh && new Box3().setFromObject(mesh);
    const [x, z] = object.position;
    const corners = bounds && !bounds.isEmpty() ? bounds.expandByScalar(.35) : null;
    const points = corners ? projectBox(view, corners.min.toArray(), corners.max.toArray())
      : projectBox(view, [x - 1, 0, z - 1], [x + 1, 1.2, z + 1]);
    const projected = boundsOf(points);
    if (projected) objects.set(id, projected);
  }
  const shared = boundsOf([...objects.values()].flatMap(({x0, y0, x1, y1}): Px[] => [[x0, y0], [x1, y1]]));
  return {objects, shared: shared ?? livedOf(home.shapes)};
}

export function cameraForActivity({view, box, furniture, focus, route, resident, robot}: {
  view: OrthoCamera;
  box: BoxSize;
  furniture: ActivityFurniture | null;
  focus: string | null;
  route: readonly XZ[];
  resident?: readonly [number, number] | null;
  robot?: readonly [number, number] | null;
}): Camera {
  const close = focus ? furniture?.objects.get(focus) : undefined;
  const context = close ?? furniture?.shared;
  const points: Px[] = context ? [[context.x0, context.y0], [context.x1, context.y1]] : [];
  for (const [x, z] of route) points.push(...projectBox(view, [x - .45, 0, z - .45], [x + .45, 1.9, z + .45]));
  if (robot) {
    const [x, z] = robot;
    points.push(...projectBox(view, [x - .45, 0, z - .45], [x + .45, 1.9, z + .45]));
  }
  if (resident) {
    const [x, z] = resident;
    points.push(...projectBox(view, [x - .55, 0, z - .55], [x + .55, 1.9, z + .55]));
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
  const scale = Math.min(detail ? 2.3 : 1.5, width / (subject.x1 - subject.x0), height / (subject.y1 - subject.y0));
  return {
    cx: (subject.x0 + subject.x1) / 2 + (box.width / 2 - left - width / 2) / scale,
    cy: (subject.y0 + subject.y1) / 2 + (box.height / 2 - top - height / 2) / scale,
    scale,
  };
}

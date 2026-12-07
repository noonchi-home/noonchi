import * as THREE from "three";
import type { XZ } from "../../../../src/contract/plan";
import { overlayLine, twin } from "../../../../src/design/tokens";

export type GroundGuide = {
  id: string;
  points: readonly XZ[];
  tone: "route" | "routeAhead" | "routePassed";
  opacity?: number;
  arrow?: boolean;
};

const ROUND_STEPS = 10;
const MIN_DISTANCE = .001;
const ARROW_LENGTH = .24;

function cleanPoints(points: readonly XZ[]): XZ[] {
  const clean: XZ[] = [];
  for (const [x,z] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const previous = clean.at(-1);
    if (!previous || Math.hypot(x - previous[0], z - previous[1]) >= MIN_DISTANCE) clean.push([x,z]);
  }
  return clean;
}

function arrowPoints(points: readonly XZ[]): XZ[] {
  const tip = points.at(-1);
  const from = points.at(-2);
  if (!tip || !from) return [];
  const dx = tip[0] - from[0], dz = tip[1] - from[1];
  const length = Math.hypot(dx,dz);
  const along = Math.min(ARROW_LENGTH,length);
  const u = dx / length, v = dz / length;
  const x = tip[0] - u * along, z = tip[1] - v * along;
  return [[x - v * along / 2,z + u * along / 2],tip,[x + v * along / 2,z - u * along / 2]];
}

function stroke(points: readonly XZ[], width: number, y: number): THREE.BufferGeometry {
  const radius = width / 2;
  const vertices: number[] = [];
  const put = ([x,z]: XZ) => vertices.push(x,y,z);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const length = Math.hypot(dx,dz);
    const x = -dz / length * radius, z = dx / length * radius;
    const a0: XZ = [a[0] - x,a[1] - z], a1: XZ = [a[0] + x,a[1] + z];
    const b0: XZ = [b[0] - x,b[1] - z], b1: XZ = [b[0] + x,b[1] + z];
    [a0,a1,b0,a1,b1,b0].forEach(put);
  }
  for (const [x,z] of points) {
    const rim = (index: number) => {
      const angle = index * 2 * Math.PI / ROUND_STEPS;
      return put([x + Math.cos(angle) * radius,z + Math.sin(angle) * radius]);
    };
    for (let step = 0; step < ROUND_STEPS; step++) {
      put([x,z]);
      rim(step + 1);
      rim(step);
    }
  }
  return new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
}

function buildGuide(guide: GroundGuide, points: XZ[]): THREE.Group {
  const route = new THREE.Group();
  route.name = guide.id;
  route.userData.points = points;
  const tip = guide.arrow ? arrowPoints(points) : [];
  const arrow = new THREE.Group();
  arrow.name = `${guide.id}-arrow`;
  if (tip.length) route.add(arrow);

  const design = twin[guide.tone];
  const {edgeAdd,casingAdd,y} = overlayLine.m3d;
  const coreWidth = design.width / 100;
  const layers = [
    {color:design.edge.color,width:coreWidth + edgeAdd,y:y.edge,opacity:1},
    {color:design.casing.color,width:coreWidth + casingAdd,y:y.casing,opacity:design.casing.opacity},
    {color:design.core,width:coreWidth,y:y.core,opacity:1},
  ];
  const order = guide.tone === "routePassed" ? 0 : guide.tone === "routeAhead" ? 3 : 6;
  layers.forEach((layer,index) => {
    const material = new THREE.MeshBasicMaterial({
      color:layer.color, opacity:layer.opacity * (guide.opacity ?? 1), transparent:true,
      depthTest:true, depthWrite:false, toneMapped:false,
    });
    const add = (parent: THREE.Group, path: XZ[]) => {
      const mesh = new THREE.Mesh(stroke(path,layer.width,layer.y),material);
      mesh.renderOrder = order + index;
      parent.add(mesh);
    };
    add(route,points);
    if (tip.length) add(arrow,tip);
  });
  return route;
}

function releaseGuide(group: THREE.Group) {
  const materials = new Set<THREE.Material>();
  group.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry.dispose();
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const material of materials) material.dispose();
  group.removeFromParent();
}

export class GroundRoutes {
  private readonly current = new Map<string,{guide: GroundGuide; points: XZ[]; group: THREE.Group}>();

  constructor(private readonly parent: THREE.Object3D) {}

  set(guides: readonly GroundGuide[]): boolean {
    const next = new Set<string>();
    let changed = false;
    for (const guide of guides) {
      const points = cleanPoints(guide.points);
      if (points.length < 2) continue;
      next.add(guide.id);
      const previous = this.current.get(guide.id);
      if (previous && previous.guide.tone === guide.tone && previous.guide.opacity === guide.opacity &&
          previous.guide.arrow === guide.arrow && points.length === previous.points.length &&
          points.every(([x,z],index) => x === previous.points[index]?.[0] && z === previous.points[index]?.[1])) continue;
      if (previous) releaseGuide(previous.group);
      const group = buildGuide(guide,points);
      this.current.set(guide.id,{guide,points,group});
      this.parent.add(group);
      changed = true;
    }
    for (const [id,entry] of this.current) {
      if (next.has(id)) continue;
      releaseGuide(entry.group);
      this.current.delete(id);
      changed = true;
    }
    return changed;
  }

  dispose(): void {
    this.set([]);
  }
}

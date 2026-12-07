import * as THREE from "three";

const BASE_RADIUS = .036;
const MUG_CLEARANCE_RADIUS = .068;
const MUG_HEIGHT = .096;
const SPACING = .12;
type Contact = [number, number, number];
export type SurfaceLocation = readonly [acrossX: number, acrossZ: number];

type ContactOptions = {
  location?: SurfaceLocation;
  interior?: boolean;
};

function offsets(span: number, radius: number): number[] {
  const values = [0];
  for (let at = SPACING; at < span / 2 - radius; at += SPACING) values.push(at,-at);
  return values;
}

export function surfaceContacts(surface: THREE.Object3D, count: number, {location,interior}: ContactOptions = {}): Contact[] {
  surface.updateWorldMatrix(true,true);
  const bounds = new THREE.Box3().setFromObject(surface,true);
  if (bounds.isEmpty()) return [];
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const radius = interior ? MUG_CLEARANCE_RADIUS : BASE_RADIUS;
  const candidates = location
    ? [{x:(location[0]-.5)*size.x,z:(location[1]-.5)*size.z}]
    : offsets(size.x,radius).flatMap(x => offsets(size.z,radius).map(z => ({x,z})))
      .sort((a,b) => Math.hypot(a.x,a.z)-Math.hypot(b.x,b.z));
  const ray = new THREE.Raycaster(new THREE.Vector3(),new THREE.Vector3(0,-1,0),0,size.y+.02);
  const height = (x: number, z: number) => {
    ray.ray.origin.set(x,bounds.max.y+.01,z);
    return ray.intersectObject(surface,true)[0]?.point.y;
  };
  const feet = [[radius,0],[-radius,0],[0,radius],[0,-radius]] as const;
  const contacts: Contact[] = [];
  for (const offset of candidates) {
    const x = center.x + offset.x, z = center.z + offset.z;
    const y = height(x,z);
    if (y == null || (interior && y + MUG_HEIGHT >= bounds.max.y) || !feet.every(([dx,dz]) => Math.abs((height(x+dx,z+dz) ?? Infinity)-y) < .006)) continue;
    contacts.push([x,y,z]);
    if (contacts.length >= count) break;
  }
  return contacts;
}

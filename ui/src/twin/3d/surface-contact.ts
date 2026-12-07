import * as THREE from "three";

const RADIUS = .036;
const SPACING = .12;
type Contact = [number, number, number];

function offsets(span: number): number[] {
  const values = [0];
  for (let at = SPACING; at < span / 2 - RADIUS; at += SPACING) values.push(at,-at);
  return values;
}

export function surfaceContacts(surface: THREE.Object3D, count: number): Contact[] {
  surface.updateWorldMatrix(true,true);
  const bounds = new THREE.Box3().setFromObject(surface,true);
  if (bounds.isEmpty()) return [];
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const candidates = offsets(size.x).flatMap(x => offsets(size.z).map(z => ({x,z})))
    .sort((a,b) => Math.hypot(a.x,a.z)-Math.hypot(b.x,b.z));
  const ray = new THREE.Raycaster(new THREE.Vector3(),new THREE.Vector3(0,-1,0),0,size.y+.02);
  const height = (x: number, z: number) => {
    ray.ray.origin.set(x,bounds.max.y+.01,z);
    return ray.intersectObject(surface,true)[0]?.point.y;
  };
  const feet = [[RADIUS,0],[-RADIUS,0],[0,RADIUS],[0,-RADIUS]] as const;
  const contacts: Contact[] = [];
  for (const offset of candidates) {
    const x = center.x + offset.x, z = center.z + offset.z;
    const y = height(x,z);
    if (y == null || !feet.every(([dx,dz]) => Math.abs((height(x+dx,z+dz) ?? Infinity)-y) < .006)) continue;
    contacts.push([x,y,z]);
    if (contacts.length >= count) break;
  }
  return contacts;
}

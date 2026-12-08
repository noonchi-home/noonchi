// @vitest-environment node
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { geometryLoader } from "../helpers/geometry-gltf";
import { expect, it } from "vitest";
import { overlayLine } from "../../../src/design/tokens";
import { CloidView } from "../../src/twin/3d/cloid";
import { ContactShadow, shadowAlpha } from "../../src/twin/3d/contact-shadow";
import { ResidentView } from "../../src/twin/3d/resident";

type Patch = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
const shadowIn = (root: THREE.Object3D) => root.getObjectByName("바닥 그늘") as Patch | undefined;
const castIn = (root: THREE.Object3D) => root.getObjectByName("드리운 그늘") as Patch | undefined;
const shown = (node: THREE.Object3D) => { let seen = node.visible; node.traverseAncestors(a => { seen &&= a.visible; }); return seen; };
/** The sun of the shipped bake: 60° up, to the -z side, so shadows fall to +z. */
const SUN = [0, .866025, -.5] as const;
const reach = (mesh: THREE.Object3D) => { mesh.updateWorldMatrix(true,false); return new THREE.Box3().setFromObject(mesh); };

it("is darkest under the actor and fades to nothing at the rim", () => {
  expect(shadowAlpha(0)).toBe(1);
  expect(shadowAlpha(.3)).toBe(1);
  expect(shadowAlpha(1)).toBe(0);
  expect(shadowAlpha(1.4)).toBe(0);
  let last = 1;
  for (let r = 0; r <= 1; r += .05) {
    expect(shadowAlpha(r)).toBeLessThanOrEqual(last);
    last = shadowAlpha(r);
  }
});

it("lies on the floor under the route lines without hiding what is drawn after it", () => {
  const shadow = new ContactShadow();
  expect(shadow.group.visible).toBe(false);
  shadow.set({x:2,z:5,across:.4,along:.3,heading:Math.PI / 2});
  expect(shown(shadow.mesh)).toBe(true);
  expect(shadow.mesh.position.x).toBe(2);
  expect(shadow.mesh.position.z).toBe(5);
  expect(shadow.mesh.position.y).toBeGreaterThan(0);
  expect(shadow.mesh.position.y).toBeLessThan(overlayLine.m3d.y.edge);
  expect(shadow.mesh.renderOrder).toBeLessThan(0);
  expect(shadow.mesh.material.depthWrite).toBe(false);
  expect(shadow.mesh.material.transparent).toBe(true);
  // A quad of half-size 1 lying flat: the scale is the half-size across and along the heading.
  shadow.mesh.updateMatrixWorld(true);
  const corner = new THREE.Vector3(1,0,1).applyMatrix4(shadow.mesh.matrixWorld);
  expect(Math.abs(corner.x - 2)).toBeCloseTo(.3);
  expect(Math.abs(corner.z - 5)).toBeCloseTo(.4);
  const full = shadow.mesh.material.opacity;
  shadow.set({x:2,z:5,across:.4,along:.3,heading:0,strength:.5});
  expect(shadow.mesh.material.opacity).toBeCloseTo(full / 2);
  shadow.set({x:2,z:5,across:.4,along:.3,heading:0,strength:0});
  expect(shown(shadow.mesh)).toBe(false);
  shadow.set(null);
  expect(shown(shadow.mesh)).toBe(false);
  // No sun was given: nothing is cast, even for a tall body.
  shadow.set({x:2,z:5,across:.4,along:.3,heading:0,body:{radius:.2,height:1.7}});
  expect(shown(shadow.cast)).toBe(false);
  shadow.dispose();
});

it("casts a shadow away from the sun, as long as the body is tall and whichever way the body faces", () => {
  const scene = new THREE.Scene();
  const shadow = new ContactShadow(SUN);
  scene.add(shadow.group);
  shadow.set({x:2,z:5,across:.3,along:.3,heading:0,body:{radius:.2,height:1.7}});
  expect(shown(shadow.cast)).toBe(true);
  const fallen = reach(shadow.cast);
  // The top of a 1.7 m body lands 1.7 / tan 60° = .98 m away, on the +z side; the shadow is as wide as the body.
  expect(fallen.min.z).toBeCloseTo(5 - .2, 2);
  expect(fallen.max.z).toBeGreaterThan(5 + .9);
  expect(fallen.max.z).toBeLessThan(5 + 1.15);
  expect(fallen.min.x).toBeCloseTo(2 - .2, 2);
  expect(fallen.max.x).toBeCloseTo(2 + .2, 2);
  expect(shadow.cast.position.y).toBeLessThan(shadow.mesh.position.y);
  expect(shadow.cast.material.depthWrite).toBe(false);
  shadow.set({x:2,z:5,across:.3,along:.3,heading:1.2,body:{radius:.2,height:1.7}});
  expect(reach(shadow.cast).max.z).toBeCloseTo(fallen.max.z, 4);
  expect(reach(shadow.cast).max.x).toBeCloseTo(fallen.max.x, 4);
  shadow.set({x:2,z:5,across:.3,along:.3,heading:0,body:{radius:.2,height:.9}});
  expect(reach(shadow.cast).max.z).toBeLessThan(fallen.max.z - .3);
  shadow.set({x:2,z:5,across:.3,along:.3,heading:0});
  expect(shown(shadow.cast)).toBe(false);
  expect(shown(shadow.mesh)).toBe(true);
  shadow.dispose();
  expect(scene.children).toEqual([]);
});

it("grounds the shipped CLOiD with a shadow that shows around its base", async () => {
  const bytes = await readFile(new URL("../../public/models/cloid.glb", import.meta.url));
  const asset = await geometryLoader().parseAsync(new Uint8Array(bytes).buffer, "");
  const base = new THREE.Box3().setFromObject(asset.scene);
  const scene = new THREE.Scene();
  const view = new CloidView(scene, async () => asset, () => {}, 1, SUN);
  view.draw({at:[6,3],yaw:40},false,null,0);
  expect(shown(shadowIn(scene)!)).toBe(false);
  await Promise.resolve();
  view.draw({at:[6,3],yaw:40},false,null,16);
  const shadow = shadowIn(scene)!;
  expect(shadow).toBeDefined();
  scene.updateMatrixWorld(true);
  // The robot's shadow falls away from the sun however the robot is turned.
  const fallen = reach(castIn(scene)!);
  expect(shown(castIn(scene)!)).toBe(true);
  expect(fallen.max.z - 3).toBeGreaterThan(.6);
  expect(3 - fallen.min.z).toBeLessThan(.35);
  view.draw({at:[6,3],yaw:130},false,null,24);
  expect(reach(castIn(scene)!).max.z).toBeCloseTo(fallen.max.z, 4);
  expect(reach(castIn(scene)!).min.x).toBeCloseTo(fallen.min.x, 4);
  const at = shadow.getWorldPosition(new THREE.Vector3());
  expect(at.x).toBeCloseTo(6, 2);
  expect(at.z).toBeCloseTo(3, 2);
  const spread = Math.min(shadow.scale.x, shadow.scale.z);
  const widest = Math.max(base.max.x, -base.min.x, base.max.z, -base.min.z);
  expect(spread).toBeGreaterThan(widest * 1.3);
  expect(spread).toBeLessThan(widest * 1.8);
  expect(shown(shadow)).toBe(true);
  view.draw(null,false,null,32);
  expect(shown(shadow)).toBe(false);
  view.dispose();
  expect(shadowIn(scene)).toBeUndefined();
  expect(asset.scene.parent).toBeNull();
});

it("grounds the shipped resident under the feet, and lifts the shadow off when the feet leave the floor", async () => {
  const bytes = await readFile(new URL("../../public/models/resident.glb", import.meta.url));
  const asset = await geometryLoader().parseAsync(new Uint8Array(bytes).buffer, "");
  const scene = new THREE.Scene();
  const view = new ResidentView({scene, load: async () => asset, requestRender: () => {}, sun: SUN});
  try {
    view.set({kind:"located",at:[4,0,2]}, false);
    expect(shown(shadowIn(scene)!)).toBe(false);
    view.set({kind:"standing",at:[4,0,2],heading:Math.PI / 2}, false);
    await Promise.resolve();
    const shadow = shadowIn(scene)!;
    expect(shown(shadow)).toBe(true);
    // Standing, the whole body casts: about a metre to +z.
    const fallen = reach(castIn(scene)!);
    expect(shown(castIn(scene)!)).toBe(true);
    expect(fallen.max.z - 2).toBeGreaterThan(.85);
    expect(fallen.max.z - 2).toBeLessThan(1.2);
    const feet = ["FootL","FootR"].map(name => asset.scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()));
    for (const foot of feet) {
      // Both feet stand well inside the patch, in the patch's own axes.
      const local = shadow.worldToLocal(foot.clone());
      expect(Math.hypot(local.x,local.z)).toBeLessThan(.6);
    }
    // Facing +x (heading 90°): the patch sits a little ahead of the ankles, under the whole foot.
    expect(shadow.position.x).toBeGreaterThan(feet[0]!.x);
    expect(shadow.position.x - feet[0]!.x).toBeLessThan(.1);
    expect(shadow.position.z).toBeCloseTo(2, 2);
    const standing = shadow.material.opacity;
    expect(standing).toBeGreaterThan(.3);
    // A seat far too high for the legs to reach the floor: nothing to ground.
    view.set({kind:"seated",at:[4,1.64,2],heading:Math.PI / 2}, false);
    expect(Math.min(...["FootL","FootR"].map(name => asset.scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()).y))).toBeGreaterThan(.5);
    expect(shown(shadow)).toBe(false);
    // Seated, the body rests on the seat, not the floor: only the feet are grounded.
    view.set({kind:"seated",at:[4,.44,2],heading:Math.PI / 2}, false);
    expect(shown(shadow)).toBe(true);
    expect(shadow.material.opacity).toBeCloseTo(standing, 1);
    expect(shown(castIn(scene)!)).toBe(false);
    view.set(null, false);
    expect(shown(shadow)).toBe(false);
  } finally {
    view.dispose();
  }
  expect(shadowIn(scene)).toBeUndefined();
});

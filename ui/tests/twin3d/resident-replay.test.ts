// @vitest-environment node
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, it, onTestFinished } from "vitest";
import { ResidentView } from "../../src/twin/3d/resident";
import { take09ResidentTrack } from "../../src/twin/3d/resident-replay";
import { reviewedResidentCup } from "../../src/twin/3d/cup-placement";
import { surfaceContacts } from "../../src/twin/3d/surface-contact";

const chairId = "dining_chair_78d2a498";
const sofaId = "sofa_a848b595";
const tableId = "dining_table_978b20c7";
const coffeeId = "coffee_table_38536572";
const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";

async function model(path: string) {
  const bytes = await readFile(new URL(path, import.meta.url));
  const loader = new GLTFLoader().register(() => ({name:"testGeometry",loadTexture:async () => new THREE.Texture()}));
  return loader.parseAsync(new Uint8Array(bytes).buffer, "");
}

const home = model("../../../twin/homes/mokryeon_180b/bake/mokryeon_180b_baked.glb");
async function rig(footprint = 1) {
  const house = (await home).scene;
  const find = (id:string) => house.getObjectByName(id) ?? null;
  const anchor = (id:string, surface = "object"): [number,number,number] | null => {
    const box = new THREE.Box3();
    find(id)?.traverse(part => {
      if (surface === "object" || part.name === `${id}_${surface}` || part.name.startsWith(`${id}_${surface}_`)) {
        box.expandByObject(part, true);
      }
    });
    if (box.isEmpty()) return null;
    const center = box.getCenter(new THREE.Vector3());
    return [center.x,box.max.y,center.z];
  };
  const scene = new THREE.Scene();
  const actor = await model("../../public/models/resident.glb");
  const view = new ResidentView({scene, load:async () => actor, requestRender:() => {},footprint});
  onTestFinished(() => view.dispose());
  const track = take09ResidentTrack({find,anchor}, {home:"mokryeon_180b",film});
  const seek = async (ms:number) => {
    const frame = track?.(ms);
    view.set(frame?.placement ?? null, false);
    await Promise.resolve();
    scene.updateMatrixWorld(true);
    return frame;
  };
  const bounds = (id:string) => new THREE.Box3().setFromObject(find(id) ?? new THREE.Group(), true);
  const bone = (id:string) => actor.scene.getObjectByName(id)!.getWorldPosition(new THREE.Vector3());
  const cup = (ms: number) => reviewedResidentCup({contactPoints:(id,surface,count,location) => {
    const part = find(`${id}_${surface}`);
    return part ? surfaceContacts(part,count,{location}) : [];
  }},ms);
  const skinHits = (box:THREE.Box3) => {
    const point = new THREE.Vector3();
    let hits = 0;
    actor.scene.traverse(node => {
      if (!(node instanceof THREE.SkinnedMesh)) return;
      const vertices = node.geometry.getAttribute("position");
      for (let i = 0; i < vertices.count; i++) {
        if (box.containsPoint(node.getVertexPosition(i,point).applyMatrix4(node.matrixWorld))) hits++;
      }
    });
    return hits;
  };
  return {actor,bone,bounds,cup,find,skinHits,seek,track,view};
}

it("keeps an avatar through the dining transition and camera occlusion, then clears it after departure", async () => {
  const {actor,seek} = await rig();
  expect((await seek(0))?.placement).toBeNull();
  for (const ms of [2300,4800,9100,12500,19780,25203,25703,26370,27000,28872,31300,33572,36600,43707,61000,79500,94000,99182,101315,104015]) {
    expect((await seek(ms))?.placement, `source ${ms} ms`).toBeTruthy();
    expect(actor.scene.parent?.visible, `source ${ms} ms`).toBe(true);
  }
  expect((await seek(108517))?.placement).toBeNull();
  expect(actor.scene.parent?.visible).toBe(false);
  expect(await seek(31300)).toMatchObject({placement:{kind:"walking"}});
  expect(actor.scene.parent?.visible).toBe(true);
});

it("approaches from the kitchen side and displays the dining chair only while it is used", async () => {
  const {bounds,skinHits,seek} = await rig();
  const tableParts = ["top","apron","leg_+1+1","leg_+1-1","leg_-1+1","leg_-1-1"].map(part => `${tableId}_${part}`);
  const obstacles = ["wall_kitchen_bath", "wall_bath_center_right", "kitchen_cabinet_23109a26", ...tableParts, chairId]
    .map(id => [id,bounds(id).expandByScalar(-.005)] as const);
  expect((await seek(0))?.seatId).toBeUndefined();
  for (let ms = 1800; ms < 10000; ms += 125) {
    const frame = await seek(ms);
    expect(frame?.seatId).toBe(chairId);
    expect(frame?.placement?.at[0]).toBeLessThan(9.50);
    for (const [id,box] of obstacles) {
      const occupied = id === chairId ? box.clone().translate(new THREE.Vector3(-(frame?.seatPull ?? 0),0,0)) : box;
      expect(skinHits(occupied), `${id} at ${ms} ms`).toBe(0);
    }
  }
  for (const ms of [10650,11300,25700,26500,27400,28900]) expect((await seek(ms))?.seatId).toBe(chairId);
  for (const ms of [31300,37000,98400,108517]) expect((await seek(ms))?.seatId).toBeUndefined();
  expect((await seek(11300))?.seatId).toBe(chairId);
},20000);

it("takes the dining aisle during the rise and keeps the actor clear of the baked tabletop and coffee table", async () => {
  const {actor,find,bounds,skinHits,seek} = await rig();
  const tabletop = bounds(`${tableId}_top`).expandByScalar(-.005);
  const coffee = bounds(coffeeId).expandByScalar(-.005);
  for (const [start,end] of [[9550,11800],[25000,27700]]) {
    for (let ms = start!; ms <= end!; ms += 25) {
      expect((await seek(ms))?.placement, `source ${ms} ms`).toBeTruthy();
      expect(skinHits(tabletop), `dining tabletop at ${ms} ms`).toBe(0);
    }
  }
  for (const [start,end] of [[34400,37300],[98400,100600]]) {
    for (let ms = start!; ms <= end!; ms += 50) {
      await seek(ms);
      expect(skinHits(coffee), `coffee table at ${ms} ms`).toBe(0);
    }
  }
  await seek(28800);
  expect(actor.scene.parent?.position.z).toBeGreaterThan(bounds(chairId).max.z + .15);
  await seek(37800);
  expect(actor.scene.parent?.position.distanceTo(new THREE.Vector3(7.631,.099,9.814))).toBeLessThan(.08);
  expect(find(sofaId)).toBeTruthy();
},20000);

it("moves the shipped rig with alternating feet and arms and reproduces a paused seek", async () => {
  const {actor,bone,seek} = await rig();
  const sample = async (ms:number) => {
    const frame = await seek(ms);
    const forward = new THREE.Vector3(0,0,1).applyQuaternion(actor.scene.parent?.quaternion ?? new THREE.Quaternion());
    return {frame, hips:bone("Pelvis"), feet:bone("FootL").sub(bone("FootR")),
      arms:bone("HandL").sub(bone("HandR")).dot(forward), forward};
  };
  const first = await sample(31300);
  expect(first.frame?.placement?.kind).toBe("walking");
  const next = await sample(32000);
  expect(first.hips.distanceTo(next.hips)).toBeGreaterThan(.35);
  const steps: Awaited<ReturnType<typeof sample>>[] = [];
  for (let ms = 30300; ms <= 32300; ms += 70) steps.push(await sample(ms));
  expect(Math.min(...steps.map(p => p.feet.y))).toBeLessThan(-.035);
  expect(Math.max(...steps.map(p => p.feet.y))).toBeGreaterThan(.035);
  expect(Math.min(...steps.map(p => p.arms))).toBeLessThan(-.12);
  expect(Math.max(...steps.map(p => p.arms))).toBeGreaterThan(.12);
  expect(await sample(31300)).toEqual(first);
});

it("waits for the source sofa turn before lowering into the cushion", async () => {
  const {seek,bone} = await rig();
  await seek(35500);
  const standing = bone("Pelvis").y;
  expect((await seek(35700))?.placement?.kind).toBe("standing");
  expect(bone("Pelvis").y).toBeCloseTo(standing, 2);
  expect((await seek(36600))?.placement?.kind).toBe("sitting");
  expect(bone("Pelvis").y).toBeLessThan(standing - .08);
  expect((await seek(37300))?.placement?.kind).toBe("seated");
});

it("follows the source dining descent through the last settling frame", async () => {
  const {seek,bone} = await rig();
  expect((await seek(9300))?.placement?.kind).toBe("standing");
  const standing = bone("Pelvis").y;
  expect((await seek(9800))?.placement?.kind).toBe("walking");
  expect((await seek(10800))?.placement?.kind).toBe("sitting");
  expect(bone("Pelvis").y).toBeLessThan(standing - .13);
  expect((await seek(11325))?.placement?.kind).toBe("sitting");
  expect((await seek(11500))?.placement?.kind).toBe("seated");
});

it.each([.8,1])("plants both feet before loading or leaving the dining chair at footprint %s", async footprint => {
  const {actor,seek,bone} = await rig(footprint);
  const feet = () => [bone("FootL"),bone("FootR")];
  const soles = () => ["FootL","FootR"].flatMap(id => {
    const pose = actor.scene.getObjectByName(id)!.matrixWorld;
    return [new THREE.Vector3(0,1,0).transformDirection(pose),new THREE.Vector3(0,0,1).transformDirection(pose)];
  });
  for (const [start,end] of [[10300,10850],[25900,26650]] as const) {
    await seek(start);
    const before = feet();
    const contact = soles();
    const hips = bone("Pelvis");
    await seek(end);
    for (const [index,foot] of feet().entries()) expect(foot.distanceTo(before[index]!)).toBeLessThan(.025);
    for (const [index,sole] of soles().entries()) expect(sole.angleTo(contact[index]!)).toBeLessThan(.03);
    expect(Math.abs(bone("Pelvis").y-hips.y)).toBeGreaterThan(.1);
    expect(Math.abs(bone("Pelvis").z-hips.z)).toBeLessThan(.06);
  }
});

it.each([.8,1])("reaches the baked mug contact, drinks at the lip, and sets it down at footprint %s", async footprint => {
  const {actor,seek,view,bone,cup,bounds,skinHits} = await rig(footprint);
  await seek(18300);
  const naturalHand = bone("HandR");
  const pose = (ms:number) => {
    view.poseCup(cup(ms));
    actor.scene.updateWorldMatrix(true,true);
    const base = new THREE.Vector3(...view.cupGrip() ?? [Infinity,Infinity,Infinity]);
    const rotation = view.cupRotation() ?? new THREE.Quaternion();
    return {base,rotation};
  };
  expect(pose(19100).base.distanceTo(new THREE.Vector3(9.819,.75,4.384))).toBeLessThan(.012);
  const {base,rotation} = pose(21800);
  expect(base.y).toBeGreaterThan(.98);
  expect(new THREE.Vector3(0,1,0).applyQuaternion(rotation).angleTo(new THREE.Vector3(0,1,0))).toBeGreaterThan(.6);
  const lips = actor.scene.getObjectByName("Head")!.localToWorld(new THREE.Vector3(0,.019,.074));
  const nearestRim = Math.min(...Array.from({length:64},(_,i) => {
    const angle = i*Math.PI/32;
    return new THREE.Vector3(.043*Math.cos(angle),.096,.043*Math.sin(angle)).applyQuaternion(rotation).add(base).distanceTo(lips);
  }));
  expect(nearestRim).toBeLessThan(.015);
  expect(new THREE.Vector3(.059,.052,0).applyQuaternion(rotation).add(base).distanceTo(bone("HandR"))).toBeLessThan(.065);
  expect(pose(23933).base.distanceTo(new THREE.Vector3(9.819,.75,4.384))).toBeLessThan(.012);
  expect(pose(21800)).toEqual({base,rotation});
  view.poseCup(undefined);
  expect(bone("HandR").distanceTo(naturalHand)).toBeLessThan(.001);
  const top = bounds(`${tableId}_top`).expandByScalar(-.004);
  for (let ms = 18200; ms < 24800; ms += 100) {
    pose(ms);
    expect(skinHits(top),`tabletop at ${ms} ms`).toBe(0);
  }
});

it.each([.8,1])("keeps the wrist nearly straight while holding and drinking from the mug at footprint %s", async footprint => {
  const {actor,seek,view,bone,cup} = await rig(footprint);
  await seek(18300);
  const hand = actor.scene.getObjectByName("HandR")!;
  let worst = {ms:0,deg:0};
  for (let ms = 18200; ms < 24800; ms += 100) {
    view.poseCup(cup(ms));
    actor.scene.updateWorldMatrix(true,true);
    const forearm = bone("HandR").sub(bone("ForearmR")).normalize();
    const fingers = new THREE.Vector3(0,1,0).transformDirection(hand.matrixWorld);
    const deg = THREE.MathUtils.radToDeg(forearm.angleTo(fingers));
    if (deg > worst.deg) worst = {ms,deg};
  }
  expect(worst.deg,`wrist bend at ${worst.ms} ms`).toBeLessThan(30);
});

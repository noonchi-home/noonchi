// @vitest-environment node
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { ResidentView, residentPlacement, type ResidentPlacement } from "../../src/twin/3d/resident";

const standing: ResidentPlacement = {kind:"standing", at:[0,0,.5], heading:0};
const seated: ResidentPlacement = {kind:"seated", at:[0,.44,0], heading:0};

function fixture() {
  const scene = new THREE.Scene();
  const model = new THREE.Group();
  const bone = new THREE.Bone();
  bone.name = "Hips";
  const skin = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  skin.add(bone);
  skin.bind(new THREE.Skeleton([bone]));
  model.add(skin);
  const clip = (name: string, from: number, to: number) => new THREE.AnimationClip(name, 1,
    [new THREE.NumberKeyframeTrack("Hips.position[y]", [0,1], [from,to])]);
  const asset = {scene:model, animations:[clip("StandIdle",1,1), clip("SitIdle",.5,.5),
    clip("SitDown",1,.5), clip("StandUp",.5,1)]};
  const load = vi.fn(async () => asset);
  const requestRender = vi.fn();
  const view = new ResidentView({scene, load, requestRender});
  onTestFinished(() => view.dispose());
  return {scene, model, bone, skin, asset, load, view};
}

it("uses the actual seat height and furniture heading when a seat is identified", () => {
  const chair = new THREE.Group();
  chair.rotateY(Math.PI / 2);
  const placement = residentPlacement({find:() => chair, anchor:() => [4,.46,2]},
    {id:"chair",posture:"seated",label:"의자"}, [4.3,2.2]);
  expect(placement).toMatchObject({kind:"seated",at:[4,.46,2]});
  expect(placement?.kind === "seated" && placement.heading).toBeCloseTo(Math.PI / 2);
});

it("shows the new measured point when it conflicts with the previously observed seat", () => {
  const engine = {find:() => new THREE.Group(), anchor:(): [number, number, number] => [4,.46,2]};
  expect(residentPlacement(engine, {id:"chair",posture:"seated",label:"의자"}, [6,2])).toEqual({
    kind:"located", at:[6,0,2],
  });
});

it("draws a position marker when the posture is unknown", () => {
  const {scene, load, view} = fixture();
  view.set({kind:"located",at:[2,0,5]}, true);
  expect(scene.children.filter(child => child.visible).map(child => child.position.toArray())).toEqual([[2,.012,5]]);
  expect(load).not.toHaveBeenCalled();
  expect(view.tick(200)).toBe(false);
});

it("renders the observed initial pose and animates nearby changes until the pose is reached", async () => {
  const {bone, model, load, view} = fixture();
  view.set(seated, true);
  await Promise.resolve();
  expect(bone.position.y).toBe(.5);
  expect(view.tick(100)).toBe(false);

  view.set(standing, true);
  expect(view.tick(200)).toBe(true);
  expect(view.tick(700)).toBe(true);
  expect(bone.position.y).toBeCloseTo(.75);
  expect(model.parent?.position.z).toBeCloseTo(.25);
  expect(view.tick(1200)).toBe(false);
  expect(bone.position.y).toBe(1);

  view.set(seated, true);
  expect(view.tick(1300)).toBe(true);
  expect(view.tick(1800)).toBe(true);
  expect(bone.position.y).toBeCloseTo(.75);
  expect(view.tick(2300)).toBe(false);
  expect(bone.position.y).toBe(.5);
  expect(load).toHaveBeenCalledTimes(1);
});

it("shows the new pose immediately after a seek, a distant change or a gap in observation", async () => {
  const {bone, model, view} = fixture();
  view.set(standing, true);
  await Promise.resolve();
  view.set(seated, true);
  expect(view.tick(200)).toBe(true);
  view.set(seated, false);
  expect(view.tick(400)).toBe(false);
  expect(bone.position.y).toBe(.5);

  view.set({...standing, at:[4,0,5]}, true);
  expect(view.tick(500)).toBe(false);
  expect(bone.position.y).toBe(1);

  view.set(null, true);
  expect(model.parent?.visible).toBe(false);
  view.set(seated, true);
  expect(view.tick(600)).toBe(false);
  expect(bone.position.y).toBe(.5);
});

it("disposes an avatar delivered after its twin has already been removed", async () => {
  const {skin, asset} = fixture();
  const scene = new THREE.Scene();
  const dispose = vi.spyOn(skin.geometry, "dispose");
  let finish: ((value: typeof asset) => void) | undefined;
  const load = () => new Promise<typeof asset>(resolve => {finish = resolve;});
  const view = new ResidentView({scene, load, requestRender:vi.fn()});
  view.set(standing, true);
  view.dispose();
  finish?.(asset);
  await Promise.resolve();
  expect(scene.children).toHaveLength(0);
  expect(dispose).toHaveBeenCalledOnce();
});

it("keeps the known location visible through a failed model request", async () => {
  const scene = new THREE.Scene();
  const load = vi.fn(async () => {throw new Error("missing GLB");});
  const view = new ResidentView({scene, load, requestRender: vi.fn()});
  onTestFinished(() => view.dispose());
  view.set(seated, true);
  await Promise.resolve();
  view.set(standing, true);
  expect(scene.children.filter(child => child.visible).map(child => child.position.toArray())).toEqual([[0,.012,.5]]);
  expect(load).toHaveBeenCalledOnce();
  expect(view.tick(100)).toBe(false);
});

it("fits the shipped avatar to the sofa cushion and floor at the same body scale", async () => {
  const bytes = await readFile(new URL("../../public/models/resident.glb", import.meta.url));
  const asset = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, "");
  const scene = new THREE.Scene();
  const view = new ResidentView({scene, load: async () => asset, requestRender: () => {}});
  const at = (name: string) => asset.scene.getObjectByName(name)?.getWorldPosition(new THREE.Vector3());
  try {
    view.set(seated, false);
    await Promise.resolve();
    const head = at("Head");
    const foot = at("FootL");
    const thigh = at("ThighL");
    const shin = at("ShinL");
    expect(head && foot && thigh && shin).toBeTruthy();
    if (!head || !foot || !thigh || !shin) return;
    view.set({kind:"seated",at:[0,.539,0],heading:0}, false);
    expect(at("Head")?.y).toBeCloseTo(head.y + .099, 4);
    expect(at("FootL")?.y).toBeCloseTo(foot.y, 4);
    expect(at("ShinL")?.distanceTo(at("ThighL") ?? thigh)).toBeCloseTo(shin.distanceTo(thigh), 4);
    expect(at("FootL")?.distanceTo(at("ShinL") ?? shin)).toBeCloseTo(foot.distanceTo(shin), 4);
  } finally {
    view.dispose();
  }
});

it("keeps the shipped avatar's lower legs in front of a rotated, deep sofa", async () => {
  const sofa = new THREE.Group();
  sofa.position.set(7,0,9);
  sofa.rotateY(Math.PI/3);
  const upholstery = new THREE.MeshBasicMaterial();
  const front = new THREE.Mesh(new THREE.BoxGeometry(2.1,.30,.95),upholstery);
  front.position.y = .23;
  const cushion = new THREE.Mesh(new THREE.BoxGeometry(1.68,.168,.71),upholstery);
  cushion.name = "sofa_seat_0";
  cushion.position.set(0,.455,.11);
  sofa.add(front,cushion);
  sofa.updateMatrixWorld(true);
  const center = sofa.localToWorld(new THREE.Vector3(0,.539,.11));
  const engine = {find:() => sofa,anchor:() => center.toArray()};
  const reading = {id:"sofa",posture:"seated",label:"소파",seatKind:"sofa"} as const;
  const placement = residentPlacement(engine,reading,null);
  expect(placement?.kind).toBe("seated");

  const bytes = await readFile(new URL("../../public/models/resident.glb", import.meta.url));
  const asset = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, "");
  const scene = new THREE.Scene();
  const view = new ResidentView({scene,load:async () => asset,requestRender:() => {}});
  onTestFinished(() => view.dispose());
  view.set(placement,false);
  await Promise.resolve();
  scene.updateMatrixWorld(true);
  const posePoint = new THREE.Vector3();
  let backmostLowerLeg = Infinity;
  asset.scene.traverse(node => {
    if (!(node instanceof THREE.SkinnedMesh)) return;
    const vertices = node.geometry.getAttribute("position");
    for (let i=0;i<vertices.count;i++) {
      const local = sofa.worldToLocal(node.localToWorld(node.getVertexPosition(i,posePoint)));
      if (local.y >= .08 && local.y < .38) backmostLowerLeg = Math.min(backmostLowerLeg,local.z);
    }
  });
  expect(Number.isFinite(backmostLowerLeg)).toBe(true);
  expect(backmostLowerLeg).toBeGreaterThan(.475);
  expect(residentPlacement(engine,{...reading,seatKind:"dining_chair"},null)?.at).toEqual(center.toArray());
});

// @vitest-environment node
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, it } from "vitest";
import type { TwinCup } from "../../src/twin/3d/ObservedCup";
import { resolveCupPlacements } from "../../src/twin/3d/cup-placement";
import { surfaceContacts, type SurfaceLocation } from "../../src/twin/3d/surface-contact";

const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
const home = "mokryeon_180b";
const tableId = "dining_table_978b20c7";
const sinkId = "sink_counter_kitchen";
const observedSink: TwinCup = {
  id:sinkId, subject:"cup_1", support:"sink_counter", surface:"top", capturedAt:75578,
  fact:{kind:"relation",relation:{subject:"cup",relation:"placed_on",object:"sink",place:"kitchen"}},
};
const observedTable: TwinCup = {
  id:tableId, subject:"cup_1", support:"dining_table", surface:"top", capturedAt:8335,
  fact:{kind:"place",subject:"cup_1",value:"on_table"},
};

const baked = (async () => {
  const bytes = await readFile(new URL("../../../twin/homes/mokryeon_180b/bake/mokryeon_180b_baked.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({name:"testGeometry",loadTexture:async () => new THREE.Texture()}));
  const {scene} = await loader.parseAsync(new Uint8Array(bytes).buffer, "");
  scene.updateMatrixWorld(true);
  return scene;
})();

async function house() {
  const scene = await baked;
  const find = (id: string) => scene.getObjectByName(id) ?? scene.getObjectByName(`drawn_${id}`) ?? null;
  const part = (id: string, surface: TwinCup["surface"]) => find(id)?.getObjectByName(`${id}_${surface}`);
  const bounds = (id: string, surface: TwinCup["surface"]) => new THREE.Box3().setFromObject(part(id,surface)!,true);
  const contactPoints = (id: string, surface: TwinCup["surface"], count: number, location?: SurfaceLocation) => {
    const selected = part(id,surface);
    return selected ? surfaceContacts(selected,count,{location,interior:surface === "basin"}) : [];
  };
  const at = (ms: number, cups: readonly TwinCup[] = [], sha = film) =>
    resolveCupPlacements({contactPoints}, {cups,residentReplay:{home,film:sha,ms}});
  return {at,bounds,find,contactPoints};
}

it("seeks the reviewed mug position near the occupied long edge and living-room end", async () => {
  const {at,bounds} = await house();
  expect(at(6500,[observedTable])).toEqual([]);
  const [placement] = at(7600);
  expect(placement?.cup).toMatchObject({id:tableId,subject:"cup_1",surface:"top"});
  const top = bounds(tableId,"top");
  const [x,y,z] = placement!.at;
  expect(x-top.min.x).toBeGreaterThan(.16);
  expect(top.getCenter(new THREE.Vector3()).x-x).toBeGreaterThan(.06);
  expect(top.max.z-z).toBeGreaterThan(.14);
  expect(top.max.z-z).toBeLessThan(.36);
  expect(y).toBeCloseTo(top.max.y,5);
  expect(at(19250,[observedTable])).toEqual([]);
  expect(at(24200)[0]?.at).toEqual(placement!.at);
});

it("waits for release and rests the mug inside the baked main basin", async () => {
  const {at,bounds,find} = await house();
  expect(at(66000,[observedTable])).toEqual([]);
  expect(at(74900,[observedSink])).toEqual([]);
  const [placement] = at(75578,[observedSink]);
  expect(placement?.cup).toMatchObject({id:sinkId,subject:"cup_1",surface:"basin"});
  const [x,y,z] = placement!.at;
  const basin = bounds(sinkId,"basin");
  const rim = bounds(sinkId,"top").max.y;
  const center = basin.getCenter(new THREE.Vector3());
  expect(x-center.x).toBeGreaterThan(.04);
  expect(z-center.z).toBeGreaterThan(.08);
  expect(y + .096).toBeLessThan(rim);
  const support = find(sinkId)!;
  for (const [dx,dz] of [[0,0],[.067,0],[-.044,0],[0,.044],[0,-.044]]) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x+dx!,rim+.01,z+dz!),new THREE.Vector3(0,-1,0));
    const hit = ray.intersectObject(support,true)[0];
    expect(hit?.object.name).toBe(sinkId+"_basin");
    expect(hit?.point.y).toBeCloseTo(y,5);
  }
  expect(at(116000)[0]?.at).toEqual(placement!.at);
  expect(at(75578,[observedSink],"unreviewed")[0]?.cup).toMatchObject({surface:"top"});
});

it("keeps one mug with each reviewed holder until the next surface contact", async () => {
  const {at,contactPoints} = await house();
  const personHand: [number,number,number] = [9.53,.99,4.36];
  const robotHand: [number,number,number] = [6.42,.72,.87];
  const cupGrip = (holder: "resident" | "cloid") => holder === "resident" ? personHand : robotHand;
  const resolve = (ms: number, cups: readonly TwinCup[]) =>
    resolveCupPlacements({contactPoints,cupGrip}, {cups,residentReplay:{home,film,ms}});
  expect(resolve(21800,[observedTable])).toEqual([{cup:{subject:"cup_1",holder:"resident"},at:personHand}]);
  expect(resolve(65000,[observedSink])).toEqual([{cup:{subject:"cup_1",holder:"cloid"},at:robotHand}]);
  expect(resolve(74900,[observedSink])).toEqual([{cup:{subject:"cup_1",holder:"cloid"},at:robotHand}]);
  expect(resolve(75578,[observedSink])).toEqual(at(75578));
});

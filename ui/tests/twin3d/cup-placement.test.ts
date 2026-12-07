// @vitest-environment node
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { resolveHome } from "../../../src/layout/homes";
import { loadScene } from "../../../src/layout/scene";
import { TwinEngine, type EngineIo } from "../../src/twin/3d/engine";
import { nativePoseAt } from "../../src/dashboard/native-pose";
import type { TwinCup } from "../../src/twin/3d/ObservedCup";
import { resolveCupPlacements } from "../../src/twin/3d/cup-placement";
import { DINING_MUG_YAW } from "../../src/twin/3d/mug";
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

it("reaches the baked mug contacts without a jump, a moving chassis, or a wrist crossing the counter", async () => {
  const twin = new URL("../../../twin/",import.meta.url);
  const homeDir = new URL("./homes/mokryeon_180b/bake/",twin);
  const model = async (url: URL) => {
    const bytes = await readFile(url);
    const gltf = new GLTFLoader().register(() => ({name:"testGeometry",loadTexture:async () => new THREE.Texture()}));
    return gltf.parseAsync(new Uint8Array(bytes).buffer,"");
  };
  const {at,bounds} = await house();
  const robot = await model(new URL("../../public/models/cloid.glb",import.meta.url));
  const fixture = loadScene(resolveHome(fileURLToPath(twin),home))!;
  const manifest = JSON.parse(await readFile(new URL("manifest.json",homeDir),"utf8"));
  const renderer = {
    setDrawingBufferSize() {}, shadowMap:{}, info:{reset() {}}, capabilities:{getMaxAnisotropy:()=>1},
    compileAsync:async()=>{}, render() {}, dispose() {}, forceContextLoss() {},
  } as unknown as THREE.WebGLRenderer;
  const io: EngineIo = {
    renderer:()=>renderer,
    json:async <T,>(url:string) => (url.endsWith("manifest.json") ? manifest : {scene:fixture}) as T,
    gltf:async path => path.endsWith("/cloid.glb") ? robot : model(new URL("mokryeon_180b_baked.glb",homeDir)),
    texture:async()=>new THREE.Texture(),
  };
  let pending: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame",(cb:FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal("cancelAnimationFrame",()=>{ pending = undefined; });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const engine = await TwinEngine.load({canvas:{} as HTMLCanvasElement,home,box:{width:860,height:630},dpr:1,io});
  onTestFinished(() => engine.dispose());
  const gripped = new THREE.Group();
  engine.scene.add(gripped);
  const calibration = {
    filmSha:film,track:null,
    replay:{use:"video" as const,start:[10.8,2.7] as [number,number],startYaw:117,walks:[
      {fromMs:48500,toMs:55500,to:"table",path:[[9.3,2.7],[9.3,4.5]]},
      {fromMs:62500,toMs:72600,to:"sink",path:[[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,.9]]},
    ]},
  } satisfies NonNullable<Parameters<typeof nativePoseAt>[0]>;
  const seek = (ms:number, reach = true) => {
    const pose = nativePoseAt(calibration,ms);
    expect(pose.pose).not.toBeNull();
    engine.setCupReplayTime(reach ? ms : undefined);
    engine.setEye({...pose.pose!,at:"",tracking:"ok"}, {clip:"CloidIdle",seconds:ms/1000}, true,pose.chassis?.yawDeg);
    const cb = pending;
    pending = undefined;
    cb?.(ms);
  };
  seek(59000);
  await Promise.resolve();
  const bone = (name:string) => robot.scene.getObjectByName(name)!;
  const headForward = () => bone("Head").localToWorld(new THREE.Vector3(0,0,1))
    .sub(bone("Head").getWorldPosition(new THREE.Vector3())).normalize();
  const compare = (ms:number, contact:readonly [number,number,number], expectedChassis:THREE.Vector3) => {
    seek(ms,false);
    const calibrated = headForward();
    const torsoIdle = bone("Torso").quaternion.clone();
    seek(ms);
    expect(headForward().angleTo(calibrated)).toBeLessThan(.001);
    expect(bone("Torso").quaternion.angleTo(torsoIdle), `torso at ${ms} ms`).toBeLessThan(.35);
    expect(robot.scene.parent?.position.distanceTo(expectedChassis)).toBeLessThan(.001);
    expect(gripped.visible).toBe(true);
    expect(gripped.position.distanceTo(new THREE.Vector3(...contact))).toBeLessThan(.02);
  };
  engine.setCupGrip(gripped,{holder:"cloid"});
  const table = at(59500)[0]!.at, basin = at(75270)[0]!.at;
  for (const offset of [-1000/30,0,1000/30]) {
    compare(59550+offset,table,new THREE.Vector3(9.3,0,4.5));
    const diningHandle = new THREE.Vector3(1,0,0).applyAxisAngle(new THREE.Vector3(0,1,0),DINING_MUG_YAW);
    expect(new THREE.Vector3(1,0,0).applyQuaternion(gripped.quaternion).angleTo(diningHandle)).toBeLessThan(.01);
    compare(75233+offset,basin,new THREE.Vector3(6.6,0,.9));
    expect(new THREE.Vector3(1,0,0).applyQuaternion(gripped.quaternion).angleTo(new THREE.Vector3(1,0,0))).toBeLessThan(.01);
  }
  seek(60080);
  expect(gripped.position.y-table[1]).toBeGreaterThan(.14);
  expect(gripped.position.x).toBeCloseTo(table[0],2);
  for (const ms of [61500,61650,62499,62500,62750,63000]) {
    seek(ms);
    expect(gripped.position.y, `carried mug at ${ms} ms`).toBeGreaterThan(table[1] + .02);
  }
  seek(74750);
  expect(gripped.position.y).toBeGreaterThan(bounds(sinkId,"top").max.y + .015);
  for (const handoff of [61650,73460,75233]) {
    seek(handoff-1000/30);
    const before = gripped.position.clone();
    seek(handoff+1000/30);
    expect(gripped.position.distanceTo(before), `cup at ${handoff} ms`).toBeLessThan(.015);
  }

  const countertop = engine.find(sinkId)?.getObjectByName(sinkId+"_top");
  expect(countertop).toBeTruthy();
  const down = new THREE.Raycaster(new THREE.Vector3(0,2,0),new THREE.Vector3(0,-1,0));
  for (const ms of [74300,74600,74900,75000,75133,75233,75350,75750,76050]) {
    seek(ms);
    expect(bone("ElbowR").position.length()).toBeCloseTo(.25179,4);
    expect(bone("WristR").position.length()).toBeCloseTo(.22462,4);
    for (const name of ["Tapered_forearm_fairing001","Wrist_satin_instrument_cover001","Wrist_white_outer_gauntlet001"]) {
      const mesh = bone(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`Missing rig part ${name}`);
      const vertices = mesh.geometry.getAttribute("position");
      const point = new THREE.Vector3();
      for (let index=0; index<vertices.count; index++) {
        mesh.localToWorld(point.fromBufferAttribute(vertices,index));
        if (point.x < 5.52 || point.x > 6.179 || point.z < .25 || point.z > 1.08) continue;
        down.ray.origin.set(point.x,2,point.z);
        const top = down.intersectObject(countertop!,true)[0]?.point.y;
        if (top !== undefined) expect(point.y,`${name} at ${ms} ms`).toBeGreaterThan(top);
      }
    }
  }
},20000);

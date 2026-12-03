// 장면 VLM 물건(scene.objects)으로 보임·되살림·확정·든 컵 잇기(VLM 무조건 우선, src/world/merge.ts). 물건 식별은 자리로 하고 종류는 따로 바꾼다(core.matchAt·voteClass).
// 가로 유리컵 실제 판 r2·r3(2026-11-18): 붙잡은 장면에서 YOLO가 컵을 놓쳐 VLM이 보는 컵이 사라짐이 됐고, 1인칭 집기에서 들린 컵이 새 id(cup_21)로 생겨 집기가 끝나지 않았다.
import { describe, expect, it } from "vitest";
import type { Detection, SceneObservation } from "../src/contract/observe.js";
import type { SceneState } from "../src/observe/scene.js";
import { WorldState } from "../src/world/state/world.js";
import { cameraAt as phoneCameraAt, map as homeMap } from "./helpers/home-realism.js";
import type { DetLabel } from "../src/world/vocab.js";
import { cylinderBox, engineFrame, LOOK_SIZE, LOOK_VIEW } from "./helpers/camera.js";
import { det as mkDet } from "./helpers/detectors.js";
import { see } from "./helpers/vlm-scene.js";

// 바닥만 있는 집. 컵 [230, 170, 20, 10](엔진 프레임 픽셀)은 바닥 (1.5, 0, 0)이다
const ws = () => new WorldState({ evidenceStepMs: 1000, surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "kitchen", label: "주방" }), devices: () => [] });
const det = (label: DetLabel, box: [number, number, number, number], score = 0.8): Detection => mkDet(label, score, box, 0);
const CUP: [number, number, number, number] = [230, 170, 20, 10];
const cupIn = det("cup", CUP);
/** 들린 컵: 상자 아랫변이 바닥 자리와 멀다. */
const lifted = det("cup", [60, 300, 40, 20]);
const frac = (b: [number, number, number, number]) => ({ x: b[0] / 480, y: b[1] / 360, w: b[2] / 480, h: b[3] / 360 });
/** 그 사진의 카메라·크기·폰 눈(새 물건은 폰 눈을 아는 사진에서만 만든다). */
const look = { view: LOOK_VIEW, ...LOOK_SIZE, eye: [0, 0] as [number, number] };
/** 전체 사진 YOLO 한 장(빠른 프레임: 장면 VLM 답 없음). eye: 그 사진을 찍은 폰 눈 수평 자리(없으면 모름). YOLO 물건 감지는 World State 물건을 바꾸지 않는다. */
const full = (w: WorldState, id: string, atMs: number, dets: Detection[], eye?: [number, number]) =>
  w.applyDetections({ ...engineFrame(id, atMs, { view: LOOK_VIEW }), eye: eye ? { position: eye, height_m: 1.4, yaw_deg: 0, pitch_deg: 0 } as never : null }, dets);
/** 같은 사진의 YOLO 감지 + 장면 VLM 답(감지와 이은 물건): 물건은 이것으로만 생긴다. */
const vfull = (w: WorldState, id: string, atMs: number, dets: Detection[], eye: [number, number] = [0, 0]) =>
  see(w, { ...engineFrame(id, atMs, { view: LOOK_VIEW }), eye: { position: eye, height_m: 1.4, yaw_deg: 0, pitch_deg: 0 } as never }, dets);
/** 장면 VLM 답: 물건 하나(종류·상자·det)와 그 사실. */
const scene = (o: { cls?: string; box?: [number, number, number, number]; det?: string | null; facts?: SceneState[] } = {}): SceneObservation => ({
  
  objects: [{ id: "v1", cls: o.cls ?? "cup", box: frac(o.box ?? CUP), det: o.det ?? null }],
  observations: (o.facts ?? []).map((state) => ({ object_id: "v1", state })),
});
const none: SceneObservation = { objects: [], observations: [] };
const objs = (w: WorldState, at: number) => w.view(at).objects.map((o) => [o.id, o.cls, o.status]);

describe("장면 VLM 물건: VLM 무조건 우선", () => {
  it("원본 두 장에서 식탁이 특정되면 유일한 등록 식탁만 잇고 컵의 좌표와 사람의 구역은 비워 둔다", () => {
    const table={id:"registered-dining-table",label:"식탁",kind:"table" as const,dining:true as const,center:[8,4] as [number,number],top:.75,radius:1};
    for(const count of [1,2]){
      const world=new WorldState({evidenceStepMs:1000,surfaces:()=>Array.from({length:count},(_,i)=>({...table,id:table.id+i})),
        floorAt:()=>0,roomAt:()=>null,devices:()=>[]});
      const photo=(at:number,relation:string|null,stream="source")=>{
        const scene:SceneObservation={objects:[{id:"v1",cls:"cup",box:frac(CUP),det:null}],
          observations:[{object_id:"v1",state:"on_table"}],household:{seats:"unknown",dining_food:"unknown",people:[],cup_on_dining_table:relation}};
        world.applyScene("e"+at,at,scene,new Map(),undefined,at,at,undefined,stream);
        return world.view(at);
      };
      photo(1000,"v1");
      const second=photo(2000,"v1");
      expect(second.objects[0]).toMatchObject({id:"cup_1",surface:count===1?table.id+"0":null,position:null,room:null});
      expect(second.household_photo?.proof).toBeNull();
      expect(photo(3000,null).objects[0]?.surface).toBeNull();
      photo(4000,"v1");
      expect(photo(5000,"v1","different-session").objects[0]?.surface).toBeNull();
    }
  });
  // 시연자 카메라가 다른 곳을 비춰 컵이 답에 없는 사진은 컵이 식탁을 떠난 것이 아니다(2026-12-03 control 원칙, 05: 35초 부엌 사진 뒤 미리 만든 컵 치우기가 「대상을 다시 확인하지 못함」으로 닫혔다)
  it("식탁으로 특정한 위치 없는 컵은 그 컵이 답에 없는 사진(카메라가 다른 곳)에서 식탁 자리를 지키고, 그 컵을 다시 보며 식탁을 말하지 않으면 비운다", () => {
    const table={id:"registered-dining-table",label:"식탁",kind:"table" as const,dining:true as const,center:[8,4] as [number,number],top:.75,radius:1};
    const world=new WorldState({evidenceStepMs:1000,surfaces:()=>[table],floorAt:()=>0,roomAt:()=>null,devices:()=>[]});
    const photo=(at:number,relation:string|null,cup=true)=>{
      const scene:SceneObservation={objects:cup?[{id:"v1",cls:"cup",box:frac(CUP),det:null}]:[],
        observations:cup?[{object_id:"v1",state:"on_table"}]:[],household:{seats:"unknown",dining_food:"unknown",people:[],cup_on_dining_table:relation}};
      world.applyScene("e"+at,at,scene,new Map(),undefined,at,at,undefined,"source");
      return world.view(at).objects.find((o)=>o.id==="cup_1");
    };
    photo(1000,"v1");
    expect(photo(2000,"v1")?.surface).toBe(table.id);
    expect(photo(3000,null,false)?.surface).toBe(table.id);
    expect(photo(4000,null,false)?.surface).toBe(table.id);
    expect(photo(5000,null)?.surface).toBeNull();
  });

  it("집 사진은 장면 그래프 답이 사람 장소로 말한 방을 싣는다: 사람 → 방 줄이 먼저, 없으면 사람 관계 줄의 장소 칸, 방이 둘이거나 모름이면 싣지 않는다", () => {
    const world=new WorldState({surfaces:()=>[],floorAt:()=>0,roomAt:()=>null,devices:()=>[]});
    const photo=(at:number,relations:{subject:string;relation:string;object:string;place:string}[])=>{
      world.applyScene("e"+at,at,{objects:[],observations:[],household:{seats:"unknown",dining_food:"unknown",people:[],cup_on_dining_table:null},relations},new Map(),undefined,at,at);
      return world.view(at).household_photo?.person_room;
    };
    expect(photo(1000,[{subject:"person",relation:"standing_at",object:"dining_table",place:"kitchen"},{subject:"person",relation:"living_room",object:"none",place:"living_room"}])).toBe("living_room");
    expect(photo(2000,[{subject:"person",relation:"standing_at",object:"counter",place:"kitchen"}])).toBe("kitchen");
    expect(photo(3000,[{subject:"person",relation:"living_room",object:"none",place:"living_room"},{subject:"person",relation:"kitchen",object:"none",place:"kitchen"}])).toBeUndefined();
    expect(photo(4000,[{subject:"person",relation:"not_visible",object:"none",place:"unknown"}])).toBeUndefined();
  });

  // 실제 07: 물병을 따르는 손을 컵(cup_2)으로 본 뒤 머그를 들자 든 물건이 cup_2로 이어져 식탁에 묶인 cup_1이 22.8초에 사라짐이 됐다.
  // 28.5초부터 VLM이 다시 놓은 머그(cup_2)를 식탁 위로 답했는데 묶음이 사라진 cup_1에 남아 cup_2가 식탁을 얻지 못했고, 컵 치우기 대상이 없었다
  it("식탁에 묶인 컵이 사라짐이 되면 묶음을 풀고, 그 뒤 식탁 위로 답한 다른 컵이 식탁 자리를 얻는다(묶인 컵이 살아 있으면 지금처럼 지킨다)", () => {
    const table={id:"registered-dining-table",label:"식탁",kind:"table" as const,dining:true as const,center:[8,4] as [number,number],top:.75,radius:1};
    const world=new WorldState({evidenceStepMs:1000,surfaces:()=>[table],floorAt:()=>0,roomAt:()=>null,devices:()=>[]});
    const photo=(at:number,cups:[string,"on_table"|"in_hand"][],relation:string|null)=>{
      const scene:SceneObservation={objects:cups.map(([id])=>({id,cls:"cup",box:frac(CUP),det:null})),
        observations:cups.map(([object_id,state])=>({object_id,state})),household:{seats:"unknown",dining_food:"unknown",people:[],cup_on_dining_table:relation}};
      world.applyScene("e"+at,at,scene,new Map(),undefined,at,at,undefined,"source");
      return Object.fromEntries(world.view(at).objects.map((o)=>[o.id,[o.status,o.surface]]));
    };
    photo(1000,[["v1","on_table"]],"v1");
    photo(2000,[["v1","on_table"],["v2","in_hand"]],"v1");
    photo(3000,[["v1","on_table"],["v2","in_hand"]],"v1");
    // 머그를 들어 마심: 답의 든 컵은 cup_2로 이어지고 cup_1은 답에 없다(묶인 cup_1이 살아 있는 동안은 식탁을 지킨다)
    expect(photo(4000,[["v1","in_hand"]],null)).toMatchObject({cup_1:["present",table.id]});
    for (let t=5000;t<=8000;t+=1000) photo(t,[["v1","in_hand"]],null);
    const gone=photo(9000,[["v1","in_hand"]],null);
    expect(gone.cup_1?.[0]).toBe("gone");
    expect(gone.cup_2).toEqual(["present",null]);
    // 다시 놓은 머그를 식탁 위로 답한다: 식탁 위가 확정되고 같은 식탁을 이어 말한 사진에서 면을 얻는다
    photo(10_000,[["v1","on_table"]],"v1");
    photo(11_000,[["v1","on_table"]],"v1");
    expect(photo(12_000,[["v1","on_table"]],"v1")).toMatchObject({cup_2:["present",table.id]});
  });

  it("YOLO가 놓쳐도 장면 VLM이 그 자리 컵을 답하는 동안은 사라지지 않고, VLM이 그 컵을 빼고 답하면 사라진다", () => {
    const run = (vlm: boolean) => {
      const w = ws();
      for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
      for (let t = 2500; t <= 12_000; t += 500) {
        full(w, `e${t}`, t, []);
        if (t % 2000 === 0) w.applyScene(`e${t}`, t, vlm ? scene() : none, new Map(), look);
      }
      return w.view(12_000).objects[0]!.status;
    };
    expect(run(true)).toBe("present");
    expect(run(false)).toBe("gone");
  });

  it("사라진 컵을 장면 VLM이 그 자리에서 답하면(더 새 촬영) 되살린다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    for (let t = 2500; t <= 9500; t += 500) vfull(w, `e${t}`, t, []);
    expect(objs(w, 9500)).toEqual([["cup_1", "cup", "gone"]]);
    const changes = w.applyScene("e10000", 10_000, scene(), new Map(), look);
    expect(changes).toContainEqual(expect.objectContaining({ kind: "appeared", subject: "cup_1" }));
    expect(objs(w, 10_000)).toEqual([["cup_1", "cup", "present"]]);
  });

  it("YOLO 감지 없이 장면 VLM 사진 2장(서로 다른 원본 프레임)이 같은 자리 컵을 답하면 확정한다. 1장·같은 프레임 두 답은 확정하지 않는다", () => {
    const w = ws();
    w.applyScene("e1000", 1000, scene(), new Map(), look);
    w.applyScene("e1000", 1000, scene(), new Map(), look);
    full(w, "e1500", 1500, []);
    expect(w.view(1500).objects).toEqual([]);
    w.applyScene("e3000", 3000, scene(), new Map(), look);
    expect(objs(w, 3000)).toEqual([["cup_1", "cup", "present"]]);
  });
});

describe("든 컵 잇기(1인칭 집기)", () => {
  it("식탁 컵 가까이(폰 눈 1.5m 안)에서 들린 컵을 YOLO가 다른 자리 새 후보로 잡아도, 장면 VLM이 손에 있음으로 답하면 그 컵(cup_1)으로 잇고 손에 있음을 넣는다. 새 id가 생기지 않는다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    // 그 사진을 찍은 때의 폰 눈(Codex 25ddddd 6: 답이 온 때의 눈이 아니다)
    const near = { ...look, eye: [1, 0] as [number, number] };
    w.setEye({ position: [9, 9], height_m: 1.4, yaw_deg: 0, pitch_deg: 0 }, 2000);
    full(w, "e2500", 2500, [lifted], [1, 0]);
    const r = full(w, "e3000", 3000, [lifted], [1, 0]);
    w.applyScene("e3000", 3000, scene({ box: [60, 300, 40, 20], det: "d1", facts: ["in_hand"] }), r.ids, near);
    expect(r.ids.get("d1")).toBe("cup_1");
    // 손에 있음은 VLM 사진 2장 이어서일 때만 켠다(가로 유리컵 r4: 손이 없는 장면 한 장의 손에 있음 오탐)
    expect(w.view(3000).objects.find((o) => o.id === "cup_1")!.facts.place?.value).not.toBe("in_hand");
    const r2 = full(w, "e4000", 4000, [lifted], [1, 0]);
    w.applyScene("e4000", 4000, scene({ box: [60, 300, 40, 20], det: "d1", facts: ["in_hand"] }), r2.ids, near);
    expect(w.view(4000).objects.find((o) => o.id === "cup_1")!.facts.place?.value).toBe("in_hand");
    for (let t = 4500; t <= 8000; t += 500) full(w, `e${t}`, t, [lifted], [1, 0]);
    expect(objs(w, 8000)).toEqual([["cup_1", "cup", "present"]]);
  });

  // 식탁 관찰 자리(폰 눈)에서 식탁 컵까지 2.5m: 사용자가 식탁에서 컵을 들어 마시는 장면(시연 오프닝 · 컵 ①)
  const far = { ...look, eye: [4, 0] as [number, number] };
  const liftTwice = (w: WorldState, box: [number, number, number, number], eye = far) => {
    const ids = new Map<string, string>();
    w.applyScene("e3000", 3000, scene({ box, facts: ["in_hand"] }), ids, eye);
    w.applyScene("e4000", 4000, scene({ box, facts: ["in_hand"] }), new Map(), eye);
    return { ids, place: w.view(4000).objects.find((o) => o.id === "cup_1")!.facts.place?.value };
  };
  it("폰 눈에서 2.5m 떨어진 식탁 컵도 손에 있음 상자가 그 컵을 들어 올린 자리에 비치면 그 컵으로 잇고 손에 있음을 넣는다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    // 식탁 컵(사진 가운데 240, 180)을 들어 올려 그 위에 비친 상자
    const r = liftTwice(w, [228, 120, 24, 40]);
    expect(r.ids.get("v1")).toBe("cup_1");
    expect(r.place).toBe("in_hand");
  });
  // 손에 있음 답은 VLM 해석대로 잇는다(사용자 결정 2026-11-29): 사진 상자 자리 · 폰 눈 거리로 고르지 않는다
  it("확인된 같은 종류 컵이 하나면 손에 있음 상자가 그 컵 자리와 떨어져 있어도, 폰 눈이 6m 떨어져 있어도 그 컵으로 잇고 손에 있음을 넣는다", () => {
    const apart = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(apart, `e${t}`, t, [cupIn]);
    const r = liftTwice(apart, [60, 300, 40, 20]);
    expect(r.ids.get("v1")).toBe("cup_1");
    expect(r.place).toBe("in_hand");
    const beyond = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(beyond, `e${t}`, t, [cupIn]);
    const b = liftTwice(beyond, [228, 120, 24, 40], { ...look, eye: [6, 0] });
    expect(b.ids.get("v1")).toBe("cup_1");
    expect(b.place).toBe("in_hand");
  });
  it("손에 있음 답은 같은 종류만 잇는다: 식탁 컵을 들어 올린 자리에 비친 병 답(물병으로 따름)은 cup_1에 잇지 않고 cup_1은 컵으로 남는다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    const ids = new Map<string, string>();
    w.applyScene("e3000", 3000, scene({ cls: "bottle", box: [228, 120, 24, 40], facts: ["in_hand"] }), ids, far);
    expect(ids.get("v1")).not.toBe("cup_1");
    expect(w.view(3000).objects.find((o) => o.id === "cup_1")).toMatchObject({ cls: "cup" });
  });
  it("확인된 같은 종류 컵이 둘이면 손에 있음인 컵으로 잇고, 손에 있음인 컵이 없으면 잇지 않는다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    liftTwice(w, [60, 300, 40, 20]);
    // cup_1을 든 채 다른 자리 컵 v2가 두 장 보여 cup_2가 확정된 뒤의 손에 있음 답
    const both = (id: string, at: number) => {
      const ids = new Map<string, string>();
      w.applyScene(id, at, { objects: [{ id: "v1", cls: "cup", box: frac([60, 300, 40, 20]), det: null }, { id: "v2", cls: "cup", box: frac([330, 170, 20, 10]), det: null }],
        observations: [{ object_id: "v1", state: "in_hand" }] }, ids, look);
      return ids;
    };
    both("e5000", 5000);
    both("e6000", 6000);
    expect(w.view(6000).objects.filter((o) => o.cls === "cup" && o.status !== "gone").map((o) => o.id).sort()).toEqual(["cup_1", "cup_2"]);
    expect(both("e7000", 7000).get("v1")).toBe("cup_1");
    const two = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(two, `e${t}`, t, [cupIn, det("cup", [330, 170, 20, 10])]);
    expect(two.view(2000).objects.map((o) => o.id).sort()).toEqual(["cup_1", "cup_2"]);
    expect(liftTwice(two, [60, 300, 40, 20]).ids.get("v1")).toBeUndefined();
  });
  it("컵이 둘일 때 같은 답이 다른 컵을 제자리(식탁 위)로 말하면 손에 있음 답은 남은 컵이다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn, det("cup", [330, 170, 20, 10])]);
    const ids = new Map<string, string>();
    w.applyScene("e3000", 3000, { 
      objects: [{ id: "v1", cls: "cup", box: frac([60, 300, 40, 20]), det: null }, { id: "v2", cls: "cup", box: frac([330, 170, 20, 10]), det: null }],
      observations: [{ object_id: "v1", state: "in_hand" }, { object_id: "v2", state: "on_table" }] }, ids, far);
    expect(ids.get("v2")).toBe("cup_2");
    expect(ids.get("v1")).toBe("cup_1");
  });

  // 식탁 관찰 자리 폰 카메라(목련 집 자리 · 바라볼 곳)와 식탁 면 위 컵
  const station = homeMap.stations.find((s) => s.id === homeMap.meal_watch)!;
  const mealCam = phoneCameraAt(station.position, station.look_at);
  const mealSize = { width: 640, height: 360 };
  const mealLook = { ...mealSize, view: mealCam, eye: station.position };
  const fwd = [station.look_at[0] - station.position[0], station.look_at[1] - station.position[1]], fwdLen = Math.hypot(fwd[0]!, fwd[1]!);
  /** 폰에서 본 옆으로 m(카메라 오른쪽, 바닥 평면). */
  const side = (p: [number, number, number], m: number): [number, number, number] => [p[0] - (fwd[1]! / fwdLen) * m, p[1], p[2] + (fwd[0]! / fwdLen) * m];
  const mealAnswer = (p: [number, number, number], state: SceneState): SceneObservation => {
    const b = cylinderBox(mealCam, p, 0.04, 0.1, mealSize);
    return { objects: [{ id: "v1", cls: "cup", box: { x: b[0] / mealSize.width, y: b[1] / mealSize.height, w: b[2] / mealSize.width, h: b[3] / mealSize.height }, det: null }], observations: [{ object_id: "v1", state }] };
  };
  /** 식탁 위 컵(cupAt)을 식탁 관찰 자리에서 두 장 보아 확정한 World State와, 2초마다 한 장씩 넣는 shot. */
  const mealWorld = (cupAt: [number, number, number]) => {
    const w = new WorldState({ evidenceStepMs: 1000, surfaces: () => [{ id: "dining_table", label: "식탁", center: [9.7, 3.7], top: 0.75, radius: 0.8 }],
      floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [] });
    let t = 0;
    const shot = (p: [number, number, number], state: SceneState) => { t += 2000; const ids = new Map<string, string>(); w.applyScene(`m${t}`, t, mealAnswer(p, state), ids, mealLook); return ids; };
    shot(cupAt, "on_table");
    shot(cupAt, "on_table");
    return { w, shot, now: () => t };
  };
  it("식탁 관찰 자리에서 앉아 입으로 당긴 컵(0.2m · 0.4m 당기고 0.4m 올림)의 손에 있음 답도 그 컵에 잇는다", () => {
    for (const [from, to] of [[9.65, 9.45], [9.75, 9.35]] as const) {
      const m = mealWorld([from, 0.75, 3.56]);
      expect(m.w.view(m.now()).objects.map((o) => [o.id, o.facts.place?.value])).toEqual([["cup_1", "on_table"]]);
      expect(m.shot([to, 1.15, 3.56], "in_hand").get("v1")).toBe("cup_1");
    }
  });
  it("식탁 관찰 자리 폰으로 본 컵 ①: 마시고 내려놓은 뒤 식탁 옆에서 들고 2초 뒤 1m 걸어도 cup_1이 손에 있음이고 든 물건이다", () => {
    const cupAt: [number, number, number] = [9.65, 0.75, 3.56];
    const m = mealWorld(cupAt);
    const mouth: [number, number, number] = [9.45, 1.15, 3.56];
    m.shot(mouth, "in_hand");
    m.shot(side(mouth, 0.15), "in_hand");
    m.shot(cupAt, "on_table");
    m.shot(cupAt, "on_table");
    // 일어나 식탁 옆에서 든 컵(옆으로 0.2m, 위로 0.3m) → 2초 뒤 주방 쪽으로 1m 걸은 자리
    m.shot(side([cupAt[0], 1.05, cupAt[2]], 0.2), "in_hand");
    m.shot([cupAt[0] - 1, 1.05, cupAt[2] - 0.1], "in_hand");
    const v = m.w.view(m.now());
    expect(v.objects.find((o) => o.id === "cup_1")?.facts.place?.value).toBe("in_hand");
    expect(v.person.holding).toContain("cup_1");
  });
});

describe("물건 식별과 종류(Codex 75104d7·38b5c83)", () => {
  it("같은 종류를 먼저 잇는다: 컵 옆 0.15m의 진짜 병이 있으면 VLM 병은 병으로 잇는다. 무리 다른 종류가 둘 이상이면 모호해 잇지 않는다", () => {
    const w = ws();
    const bottle = det("bottle", [250, 170, 20, 10]);
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn, bottle]);
    const ids = new Map<string, string>();
    w.applyScene("e3000", 3000, scene({ cls: "bottle", box: [240, 170, 20, 10] }), ids, look);
    expect(ids.get("v1")).toBe("bottle_1");
    const two = ws();
    const cupB = det("cup", [255, 170, 20, 10]);
    for (let t = 0; t <= 2000; t += 500) vfull(two, `e${t}`, t, [cupIn, cupB]);
    const ids2 = new Map<string, string>();
    two.applyScene("e3000", 3000, scene({ cls: "bottle", box: [242, 170, 20, 10] }), ids2, look);
    expect(ids2.get("v1")).not.toMatch(/^cup_/);
  });

  it("종류 바꾸기는 서로 다른 원본 프레임의 더 새 촬영만 센다: 같은 사진 재시도·늦게 온 옛 답으로 바뀌지 않는다", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    w.applyScene("e3000", 3000, scene({ cls: "bottle" }), new Map(), look);
    w.applyScene("e3000", 3000, scene({ cls: "bottle" }), new Map(), look);
    w.applyScene("e2600", 2600, scene({ cls: "bottle" }), new Map(), look);
    expect(objs(w, 3000)).toEqual([["cup_1", "cup", "present"]]);
    w.applyScene("e5000", 5000, scene({ cls: "bottle" }), new Map(), look);
    expect(objs(w, 5000)).toEqual([["cup_1", "bottle", "present"]]);
  });

  it("종류가 병으로 바뀐 cup_1 자리의 전체 사진 YOLO 컵은 새 cup_2가 아니라 cup_1이다(전체 사진도 같은 식별 규칙)", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    w.applyScene("e3000", 3000, scene({ cls: "bottle" }), new Map(), look);
    w.applyScene("e5000", 5000, scene({ cls: "bottle" }), new Map(), look);
    for (let t = 5500; t <= 9000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    expect(w.view(9000).objects.map((o) => o.id)).toEqual(["cup_1"]);
  });
});

// 가로 유리컵 실제 판 r4(2026-11-18): 컵의 놓인 곳이 VLM 답마다 식탁 위 → 선반 위 → 식탁 위 → 책상 위 → 조리대 위로 바뀌었고, 계획이 「맞지 않아 버림」으로 끝났다.
// 손이 없는 장면에서 손에 있음이 한 장 켜졌고, 상자 투영이 흔들려 같은 자리에 bottle_5가 새로 생겼다
describe("VLM 동기화 흔들림 막기", () => {
  const confirmed = () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    w.applyScene("e2000", 2000, scene({ facts: ["on_table"] }), new Map(), look);
    return w;
  };
  const place = (w: WorldState, at: number) => w.view(at).objects[0]!.facts.place?.value;

  it("확인된 물건의 놓인 곳은 VLM 사진 2장이 이어서 같은 새 값을 말할 때만 바뀐다. 한 장씩 흔들리는 값은 버린다", () => {
    const w = confirmed();
    expect(place(w, 2000)).toBe("on_table");
    const said: [number, SceneState][] = [[4000, "on_shelf"], [6000, "on_table"], [8000, "on_desk"], [10_000, "on_counter"], [12_000, "on_table"], [14_000, "on_shelf"]];
    for (const [at, s] of said) {
      w.applyScene(`e${at}`, at, scene({ facts: [s] }), new Map(), look);
      expect(place(w, at)).toBe("on_table");
    }
    // 같은 원본 프레임 두 답은 2장이 아니다
    w.applyScene("e14000", 14_000, scene({ facts: ["on_shelf"] }), new Map(), look);
    expect(place(w, 14_000)).toBe("on_table");
    w.applyScene("e16000", 16_000, scene({ facts: ["on_shelf"] }), new Map(), look);
    expect(place(w, 16_000)).toBe("on_shelf");
  });

  it("손에 있음은 VLM 사진 2장 이어서일 때만 켠다", () => {
    const w = confirmed();
    // 든 물건은 그 사진의 폰 눈 가까이 컵 하나로 잇는다(모호하면 미룬다)
    const near = { ...look, eye: [1, 0] as [number, number] };
    w.applyScene("e4000", 4000, scene({ facts: ["in_hand"] }), new Map(), near);
    w.applyScene("e6000", 6000, scene({ facts: ["on_table"] }), new Map(), near);
    expect(place(w, 6000)).toBe("on_table");
    w.applyScene("e8000", 8000, scene({ facts: ["in_hand"] }), new Map(), near);
    w.applyScene("e10000", 10_000, scene({ facts: ["in_hand"] }), new Map(), near);
    expect(place(w, 10_000)).toBe("in_hand");
  });

  it("VLM 상자 투영의 작은 흔들림(0.3m 안)은 자리를 바꾸지 않고, 0.5m 안 흔들림에도 새 id가 생기지 않는다(종류가 병으로 흔들려도)", () => {
    const w = confirmed();
    const at0 = w.view(2000).objects[0]!.position!;
    const jitter: [number, number, number, number][] = [[226, 168, 20, 10], [236, 173, 20, 10], [224, 166, 20, 10], [238, 175, 20, 10]];
    jitter.forEach((b, i) => {
      const at = 4000 + i * 2000;
      w.applyScene(`e${at}`, at, scene({ cls: i === 2 ? "bottle" : "cup", box: b }), new Map(), look);
      full(w, `y${at}`, at + 100, []);
    });
    full(w, "y12000", 12_000, []);
    full(w, "y14000", 14_000, []);
    expect(w.view(14_000).objects.map((o) => [o.id, o.cls])).toEqual([["cup_1", "cup"]]);
    expect(w.view(14_000).objects[0]!.position).toEqual(at0);
  });
});

describe("Codex 25ddddd: VLM 확정과 사라짐 판정기·가림·모호한 든 컵", () => {
  it("VLM으로 확정한 컵은 YOLO가 계속 못 봐도 그대로이고, 시야 안 VLM 사진 3장이 빼고 답하면 사라진다", () => {
    const w = ws();
    w.applyScene("e1000", 1000, scene(), new Map(), look);
    w.applyScene("e3000", 3000, scene(), new Map(), look);
    expect(objs(w, 3000)).toEqual([["cup_1", "cup", "present"]]);
    for (let t = 3500; t <= 16_000; t += 500) full(w, `e${t}`, t, []);
    expect(objs(w, 16_000)).toEqual([["cup_1", "cup", "present"]]);
    for (const t of [17_000, 18_000, 19_000]) w.applyScene(`e${t}`, t, none, new Map(), look);
    expect(objs(w, 19_000)).toEqual([["cup_1", "cup", "gone"]]);
  });

  it("가림(not_visible) 답은 있다는 근거가 아니다: 두 장이어도 확정하지 않고, 사라짐 셈을 막지 않는다", () => {
    const w = ws();
    w.applyScene("e1000", 1000, scene({ facts: ["not_visible"] }), new Map(), look);
    w.applyScene("e3000", 3000, scene({ facts: ["not_visible"] }), new Map(), look);
    full(w, "e3500", 3500, []);
    expect(w.view(3500).objects).toEqual([]);
    const y = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(y, `e${t}`, t, [cupIn]);
    for (let t = 2500; t <= 10_000; t += 500) {
      full(y, `e${t}`, t, []);
      if (t % 2000 === 0) y.applyScene(`e${t}`, t, scene({ facts: ["not_visible"] }), new Map(), look);
    }
    expect(objs(y, 10_000)).toEqual([["cup_1", "cup", "gone"]]);
  });

  it("손에 있음 VLM 물건을 이을 컵이 폰 눈 가까이에 둘이면 모호해 잇지 않는다(감지 번호가 있어도)", () => {
    const w = ws();
    const cupB = det("cup", [260, 175, 20, 10]);
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn, cupB]);
    expect(w.view(2000).objects.map((o) => o.id)).toEqual(["cup_1", "cup_2"]);
    const ids = new Map<string, string>();
    w.applyScene("e3000", 3000, scene({ box: [60, 300, 40, 20], facts: ["in_hand"] }), ids, { ...look, eye: [1, 0] });
    expect(ids.get("v1")).toBeUndefined();
    // 감지 번호(det)가 있어도 든 컵 잇기가 모호하면 감지 번호도 잇지 않는다(YOLO 감지가 물건을 정하지 않는다)
    const linked = new Map<string, string>();
    w.applyScene("e4000", 4000, scene({ box: [60, 300, 40, 20], det: "d1", facts: ["in_hand"] }), linked, { ...look, eye: [1, 0] });
    expect(linked.get("d1")).toBeUndefined();
    expect(linked.get("v1")).toBeUndefined();
  });

  it("YOLO 감지만으로는 손에 든 컵에 잇지 않는다(물건 id는 장면 VLM 답이 잇는다)", () => {
    const w = ws();
    for (let t = 0; t <= 2000; t += 500) vfull(w, `e${t}`, t, [cupIn]);
    w.applyScene("e2000", 2000, scene({ det: "d1", facts: ["in_hand"] }), new Map([["d1", "cup_1"]]), look);
    w.applyScene("e2500", 2500, scene({ det: "d1", facts: ["in_hand"] }), new Map([["d1", "cup_1"]]), look);
    expect(w.view(2500).objects[0]!.facts.place?.value).toBe("in_hand");
    const r = full(w, "e3000", 3000, [lifted], [9, 9]);
    expect(r.ids.get("d1")).not.toBe("cup_1");
  });
});

// 가로 유리컵 실제 판 r6(2026-11-18): 첫 등장부터 한 잔이 cup_9(장면 VLM)·cup_18(YOLO) 두 id였고, VLM이 한쪽만 봐 다른 쪽이 사라짐이 됐다
describe("한 잔은 처음부터 한 물건(YOLO·VLM 자리 차이)", () => {
  it("장면 VLM이 먼저 자리를 정한 컵에서 0.5m 안(0.35m)의 YOLO 감지와 이은 VLM 물건은 그 컵이다: 새 id를 만들지 않는다", () => {
    const w = ws();
    w.applyScene("e1000", 1000, scene(), new Map(), look);
    w.applyScene("e3000", 3000, scene(), new Map(), look);
    expect(objs(w, 3000)).toEqual([["cup_1", "cup", "present"]]);
    const off = det("cup", [270, 170, 20, 10]);   // 컵 자리에서 0.354m
    for (let t = 3500; t <= 7000; t += 500) vfull(w, `e${t}`, t, [off]);
    expect(objs(w, 7000)).toEqual([["cup_1", "cup", "present"]]);
  });
});

// 가로 키 큰 컵 실제 판 r1(2026-11-18): 식탁으로 걷는 동안 후면 발코니에 유령 컵(cup_10·cup_12)이 확정됐다
describe("걷는 동안 찍힌 VLM 상자로는 새 물건을 확정하지 않는다", () => {
  it("두 장의 폰 눈이 0.3m 넘게 떨어져 있으면(걷는 중) 확정하지 않고, 폰 눈을 모르는 사진으로는 만들지 않는다", () => {
    const w = ws();
    w.applyScene("e1000", 1000, scene(), new Map(), { ...look, eye: [0, 0] });
    w.applyScene("e3000", 3000, scene(), new Map(), { ...look, eye: [0.8, 0] });
    full(w, "e3500", 3500, []);
    expect(w.view(3500).objects).toEqual([]);
    const blind = ws();
    blind.applyScene("e1000", 1000, scene(), new Map(), { view: LOOK_VIEW, ...LOOK_SIZE });
    blind.applyScene("e3000", 3000, scene(), new Map(), { view: LOOK_VIEW, ...LOOK_SIZE });
    expect(blind.view(3000).objects).toEqual([]);
  });
});

// Codex(4e682c8 4): 눈 모름 사진이 오면 다음 사진에서 검사 없이 확정됐다
it("장면 VLM 후보: 폰 눈을 모르는 사진은 확인 장수에서 빼고, 다음 정상 사진부터 다시 센다", () => {
  const w = ws();
  w.applyScene("e1000", 1000, scene(), new Map(), { ...look, eye: [0, 0] });
  w.applyScene("e2000", 2000, scene(), new Map(), { view: LOOK_VIEW, ...LOOK_SIZE });
  w.applyScene("e3000", 3000, scene(), new Map(), { ...look, eye: [0.8, 0] });
  full(w, "e3500", 3500, []);
  expect(w.view(3500).objects).toEqual([]);
  w.applyScene("e4000", 4000, scene(), new Map(), { ...look, eye: [0.85, 0] });
  expect(objs(w, 4000)).toEqual([["cup_1", "cup", "present"]]);
});

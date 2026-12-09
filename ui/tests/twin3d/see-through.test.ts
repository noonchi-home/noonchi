// @vitest-environment node
// 사람 · CLOiD 앞을 가린 키 큰 물건(문 · 붙박이장 · 냉장고)은 흐리게 비쳐 보인다.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import manifest from "../../../twin/homes/mokryeon_180b/bake/manifest.json";
import home from "../../../twin/homes/mokryeon_180b/scene.json";
import { scene3d } from "../../../src/design/tokens";
import { applyDefaultView, type SceneData } from "../../src/twin/3d/cutaway";
import { BLOCKER_TOP_M, covering, fadeStep, FADE_S, SEE_THROUGH_OPACITY, SOLID_WALLS, UNUSED_ROOMS, unusedRoomParts } from "../../src/twin/3d/see-through";

/** A camera that stands to the south (+z) and looks down at 32°. */
const toward = new THREE.Vector3(0,Math.sin(32 * Math.PI / 180),Math.cos(32 * Math.PI / 180));
const box = (x0: number, x1: number, top: number, z0: number, z1: number) =>
  new THREE.Box3(new THREE.Vector3(x0,0,z0),new THREE.Vector3(x1,top,z1));
const person = {x:0,z:0,bottom:0,top:1.7,radius:.22};
const cloid = {x:0,z:0,bottom:0,top:1.3,radius:.3};

describe("which things stand in front of a body", () => {
  it("picks the door between the camera and the person, not one behind or beside them", () => {
    const covered = covering(toward,[person],[
      {id:"front",box:box(-.45,.45,2.1,1,1.1)},
      {id:"behind",box:box(-.45,.45,2.1,-1.1,-1)},
      {id:"beside",box:box(1,1.9,2.1,1,1.1)},
    ]);
    expect([...covered]).toEqual(["front"]);
  });

  it("picks a door that covers only one side of the body", () => {
    expect([...covering(toward,[person],[{id:"edge",box:box(.1,1,2.1,1,1.1)}])]).toEqual(["edge"]);
  });

  it("leaves a door alone when the camera sees the body over its top", () => {
    expect(covering(toward,[person],[{id:"far",box:box(-.45,.45,2.1,4,4.1)}]).size).toBe(0);
  });

  it("leaves low furniture alone: a table in front of the legs stays solid", () => {
    expect(BLOCKER_TOP_M).toBeGreaterThan(1.05);
    expect(covering(toward,[person],[{id:"table",box:box(-.8,.8,.75,.3,1.2)}]).size).toBe(0);
  });

  it("picks a door whose top covers only the feet nearest the camera", () => {
    // From 50° up, a 2.1 m door 1.85 m in front of CLOiD hides the front of its base and nothing above it.
    const steep = new THREE.Vector3(0,Math.sin(50 * Math.PI / 180),Math.cos(50 * Math.PI / 180));
    const door = {id:"door",box:box(-.45,.45,2.1,1.85,1.95)};
    expect([...covering(steep,[cloid],[door])]).toEqual(["door"]);
    expect(covering(steep,[cloid],[{id:"door",box:box(-.45,.45,2.1,2.4,2.5)}]).size).toBe(0);
  });

  it("looks at a seated person from the seat up: their feet are behind the seat anyway", () => {
    const steep = new THREE.Vector3(0,Math.sin(50 * Math.PI / 180),Math.cos(50 * Math.PI / 180));
    const wardrobe = {id:"wardrobe",box:box(-.6,.6,2.3,1.85,2.45)};
    expect([...covering(steep,[person],[wardrobe])]).toEqual(["wardrobe"]);
    expect(covering(steep,[{...person,bottom:.44,top:1.3}],[wardrobe]).size).toBe(0);
  });

  it("picks what covers either body", () => {
    const covered = covering(toward,[person,{...cloid,x:5}],[
      {id:"by-person",box:box(-.45,.45,2.1,1,1.1)},
      {id:"by-cloid",box:box(4.6,5.4,2.3,.8,1.4)},
    ]);
    expect([...covered].sort()).toEqual(["by-cloid","by-person"]);
  });
});

describe("fading", () => {
  it("fades a covering thing in over the fade time and out again, then forgets it", () => {
    const levels = new Map<string,number>();
    expect(fadeStep(levels,new Set(["door"]),FADE_S / 2)).toBe(true);
    expect(levels.get("door")).toBeCloseTo(.5);
    expect(fadeStep(levels,new Set(["door"]),FADE_S)).toBe(false);
    expect(levels.get("door")).toBe(1);
    expect(fadeStep(levels,new Set(),FADE_S / 4)).toBe(true);
    expect(levels.get("door")).toBeCloseTo(.75);
    expect(fadeStep(levels,new Set(),FADE_S)).toBe(false);
    expect(levels.has("door")).toBe(false);
  });

  it("waits for the next picture when no time has passed, and jumps when the time jumped", () => {
    const levels = new Map<string,number>();
    expect(fadeStep(levels,new Set(["door"]),0)).toBe(true);
    expect(levels.get("door")).toBe(0);
    expect(fadeStep(levels,new Set(["door"]),30)).toBe(false);
    expect(levels.get("door")).toBe(1);
    expect(fadeStep(levels,new Set(),-5)).toBe(false);
    expect(levels.size).toBe(0);
  });
});

describe("drawing a thing see-through", () => {
  const wood = new THREE.MeshBasicMaterial({name:"wood"});
  const build = (dashboardFurniture: boolean) => {
    const root = new THREE.Group();
    const wall = new THREE.Group();
    wall.name = "wall_w1";
    const upper = new THREE.Group();
    upper.name = "w1_upper";
    wall.add(upper);
    const stand = (name: string) => {
      const node = new THREE.Group();
      node.name = name;
      const mesh: THREE.Mesh = new THREE.Mesh(new THREE.BoxGeometry(.9,2.1,.1),wood);
      node.add(mesh);
      root.add(node);
      return mesh;
    };
    const meshes = [stand("door_1"),stand("door_2"),stand("fridge_1")] as const;
    root.add(wall);
    const cutaway = applyDefaultView({root,scene:new THREE.Scene(),target:new THREE.Vector3(),heading:[-1,0],cut:1.05,dashboardFurniture,
      data:{plan:{walls:[{id:"w1",kind:"exterior",faces:[{room:"kitchen",normal:[1,0]}]}],
        doors:[{id:"door_1",wall:"w1"},{id:"door_2",wall:"w1"}]},
        objects:[{id:"door_1",mount:"opening",plan:{wall:"w1"}},{id:"door_2",mount:"opening",plan:{wall:"w1"}},
          {id:"fridge_1",category:"appliances"}]},
      view:{...manifest.view,clip:[],hide:[],rails:{}},
      find:id => root.getObjectByName(id) ?? null,
    });
    return {cutaway,meshes};
  };
  const shown = (mesh: THREE.Mesh) => mesh.material as THREE.MeshBasicMaterial;

  it("draws only the covering thing faintly and leaves the material it shares with others alone", () => {
    const {cutaway,meshes:[first,second]} = build(true);
    expect(cutaway.standing).toEqual(expect.arrayContaining(["door_1","door_2","fridge_1"]));
    cutaway.setSeeThrough(new Map([["door_1",1]]));
    expect(shown(first)).not.toBe(wood);
    expect(shown(first)).toMatchObject({transparent:true,depthWrite:false});
    expect(shown(first).opacity).toBeCloseTo(SEE_THROUGH_OPACITY);
    expect(SEE_THROUGH_OPACITY).toBeLessThan(.25);
    expect(shown(second)).toBe(wood);
    expect(wood).toMatchObject({transparent:false,opacity:1,depthWrite:true});
  });

  it("follows the fade and puts the solid material back when it ends", () => {
    const {cutaway,meshes:[first]} = build(true);
    cutaway.setSeeThrough(new Map([["door_1",.5]]));
    expect(shown(first).opacity).toBeCloseTo(1 - (1 - SEE_THROUGH_OPACITY) / 2);
    cutaway.setSeeThrough(new Map());
    expect(shown(first)).toBe(wood);
  });

  it("keeps a thing see-through while the walls are cut again, and gives back the right material after", () => {
    const {cutaway,meshes:[,,fridge]} = build(true);
    cutaway.setSeeThrough(new Map([["fridge_1",1]]));
    cutaway.setHeading([1,0],() => false,null);
    expect(shown(fridge)).toMatchObject({transparent:true});
    cutaway.setHeading([-1,0],() => false,null);
    cutaway.setSeeThrough(new Map());
    expect(shown(fridge)).toBe(wood);
  });

  it("does not touch a door that is cut at the wall's height: it no longer stands in the way", () => {
    const {cutaway,meshes:[first]} = build(false);
    expect(cutaway.standing).not.toContain("door_1");
    const cut = first.material;
    cutaway.setSeeThrough(new Map([["door_1",1]]));
    expect(first.material).toBe(cut);
  });
});

describe("which parts of the home belong to unused rooms", () => {
  const unused = UNUSED_ROOMS.mokryeon_180b!;
  const parts = unusedRoomParts(home as unknown as SceneData,unused,[{id:"toilet_bath_center",at:[8.3,5.4]},{id:"sink_counter_kitchen",at:[6.2,1.2]}],
    SOLID_WALLS.mokryeon_180b);

  it("takes the walls the user picked in mockup A: every wall whose middle touches an unused room, building columns and shafts left standing", () => {
    // The north balcony joined later (2026-12-09), and the dining's back wall in front of it stays solid.
    expect(parts.ids.filter(id => id.startsWith("wall_") && id !== "wall_ac_703d00ba").sort()).toEqual([
      "E01","E02","E03","E07","E08","E09","E10","E18","alpha_balcony","alpha_right","alpha_top","bath_center_bottom","bath_center_left",
      "bath_center_right","bath_east_left","bath_west_right","bed_ne_bottom","bed_ne_left","bed_se_left","bed_se_top","bed_sw_right","bed_sw_top",
      "closet_right","kitchen_bath","kitchen_balcony","vest_bottom","vest_kitchen",
    ].map(id => `wall_${id}`).sort());
    expect(parts.feet).toHaveLength(27);
    expect(parts.feet).toContainEqual({a:[5.428125,4.190625],b:[8.775,4.190625],thickness:.15});
  });

  it("takes what stands in those rooms, the doors into them, their windows and floors, and leaves the rooms in use alone", () => {
    expect(parts.ids).toEqual(expect.arrayContaining(["wardrobe_0358a8fe","wall_ac_703d00ba","door_bath_center","door_main","win_vestibule",
      "toilet_bath_center","floor_bath_center","baseboard_bath_center"]));
    for (const id of ["sofa_a848b595","dining_table_978b20c7","door_balcony_living","win_kitchen","floor_living","floor_balcony_front",
      "sink_counter_kitchen","wall_front_boundary","wall_shaft_center","wall_column_ne"]) expect(parts.ids,id).not.toContain(id);
  });

  it("walls off the north balcony behind the dining table: its back wall stays solid, and the balcony and all in it fade", () => {
    expect(parts.ids).not.toContain("wall_balcony_north_bottom");
    expect(parts.ids).toEqual(expect.arrayContaining(["washer_d559f0ae","dryer_7aa61816","freezer_0c022ae2","kimchi_fridge_bce0bf96",
      "door_balcony_north","win_balcony_north","floor_balcony_north"]));
  });

  it("takes the slab and the baseboards along a faded wall: the bake left them black where the wall stood", () => {
    expect(parts.ids).toEqual(expect.arrayContaining(["slab","baseboard_living","baseboard_kitchen"]));
  });

  it("takes nothing in a home without unused rooms", () => {
    expect(unusedRoomParts(home as unknown as SceneData,[],[])).toEqual({ids:[],feet:[]});
  });
});

describe("drawing unused rooms see-through", () => {
  const wood = new THREE.MeshBasicMaterial({name:"wood"});
  const build = (unused: string[]) => {
    const root = new THREE.Group();
    const scene = new THREE.Scene();
    const part = (name: string, size: [number,number,number] = [.9,2.1,.1]) => {
      const node = new THREE.Group();
      node.name = name;
      const mesh: THREE.Mesh = new THREE.Mesh(new THREE.BoxGeometry(...size),wood);
      node.add(mesh);
      root.add(node);
      return mesh;
    };
    const meshes = {
      wall:part("wall_kb",[3,1.05,.15]),door:part("door_b"),cabinet:part("cabinet_b"),fridge:part("fridge_k"),
      floor:part("floor_bath",[3,.01,2]),kitchenFloor:part("floor_kitchen",[3,.01,2]),
    };
    const square = (x0: number, z0: number, x1: number, z1: number): [number,number][] => [[x0,z0],[x1,z0],[x1,z1],[x0,z1]];
    const cutaway = applyDefaultView({root,scene,target:new THREE.Vector3(),heading:[0,1],cut:1.05,dashboardFurniture:true,unused,
      data:{plan:{
        rooms:[{id:"kitchen",polygon:square(0,0,3,2)},{id:"bath",polygon:square(0,2,3,4)}],
        walls:[{id:"kb",kind:"interior",thickness:.15,a:[0,2],b:[3,2],faces:[{room:"kitchen",normal:[0,-1]},{room:"bath",normal:[0,1]}]}],
        doors:[{id:"door_b",wall:"kb",connects:["kitchen","bath"]}]},
      objects:[{id:"door_b",mount:"opening",plan:{wall:"kb"}},{id:"cabinet_b",category:"furniture",room:"bath"},
        {id:"fridge_k",category:"appliances",room:"kitchen"}]},
      view:{...manifest.view,clip:["cabinet_b"],hide:[],rails:{}},
      find:id => root.getObjectByName(id) ?? null,
    });
    return {cutaway,meshes,scene,root};
  };
  const shown = (mesh: THREE.Mesh) => mesh.material as THREE.MeshBasicMaterial;

  it("draws the unused room's wall, door, furniture and floor faintly, like a door in front of a person", () => {
    const {meshes} = build(["bath"]);
    for (const mesh of [meshes.wall,meshes.door,meshes.cabinet,meshes.floor]) {
      expect(shown(mesh)).toMatchObject({transparent:true,depthWrite:false});
      expect(shown(mesh).opacity).toBeCloseTo(SEE_THROUGH_OPACITY);
    }
    expect(shown(meshes.fridge)).toBe(wood);
    expect(shown(meshes.kitchenFloor)).toBe(wood);
    expect(wood).toMatchObject({transparent:false,opacity:1});
  });

  it("keeps them out of the static merge, so they can be drawn faintly", () => {
    const {cutaway,root} = build(["bath"]);
    for (const id of ["wall_kb","door_b","cabinet_b","floor_bath"]) expect(cutaway.keep,id).toContain(root.getObjectByName(id));
  });

  it("puts no dark section cap, lid or inside on a cut part of an unused room", () => {
    const {root} = build(["bath"]);
    const marks: string[] = [];
    root.traverse(node => { if (node.userData.isStencil || node.userData.isLid || node.userData.isInside) marks.push(node.name); });
    expect(marks).toEqual([]);
  });

  it("covers the wall's foot with the background colour, just above the floor, to hide floor edges baked black under the wall", () => {
    const {scene} = build(["bath"]);
    const feet: THREE.Mesh[] = [];
    scene.traverse(node => { if (node.name === "unused_wall_foot") feet.push(node as THREE.Mesh); });
    expect(feet).toHaveLength(1);
    const bounds = new THREE.Box3().setFromObject(feet[0]!);
    expect(bounds.max.y).toBeCloseTo(.003,4);
    expect(bounds.min.y).toBeLessThan(-.29);
    expect(bounds.getCenter(new THREE.Vector3()).toArray().map(v => +v.toFixed(4))).toEqual([1.5,-.1485,2]);
    expect((feet[0]!.material as THREE.MeshBasicMaterial).color.getHex()).toBe(new THREE.Color(scene3d.background).getHex());
  });

  it("draws them solid again inside the home, and faint again on the way out", () => {
    const {cutaway,meshes,scene} = build(["bath"]);
    cutaway.setInterior(true,() => false,null);
    expect(shown(meshes.wall)).toBe(wood);
    expect(shown(meshes.cabinet)).toBe(wood);
    const foot = scene.getObjectByName("unused_wall_foot")!;
    expect(foot.visible).toBe(false);
    cutaway.setInterior(false,() => false,null);
    expect(shown(meshes.wall).opacity).toBeCloseTo(SEE_THROUGH_OPACITY);
    expect(foot.visible).toBe(true);
  });

  it("leaves everything as it was when no room is unused", () => {
    const {meshes,scene} = build([]);
    expect(shown(meshes.wall)).toBe(wood);
    expect(scene.getObjectByName("unused_wall_foot")).toBeUndefined();
  });
});

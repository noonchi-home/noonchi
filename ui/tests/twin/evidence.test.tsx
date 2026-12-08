import { cleanup, render } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { SurfaceObservations } from "../../src/twin/3d/observations";
import type { TwinEngine } from "../../src/twin/3d/engine";
import { ResidentView } from "../../src/twin/3d/resident";
import { surfaceContacts } from "../../src/twin/3d/surface-contact";
import type { TwinCup } from "../../src/twin";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("uses only existing support geometry and measured floor positions, and removes stale observations", () => {
  const scene = new THREE.Scene();
  const contactPoints = vi.fn((id: string) => id === "table" ? [[1,.8,2]] : []);
  const requestRender = vi.fn();
  const resident = new ResidentView({scene, load:async () => ({scene:new THREE.Group()}), requestRender});
  const setCupGrip = vi.fn<TwinEngine["setCupGrip"]>();
  const engine = {scene,contactPoints,requestRender,setResident:resident.set.bind(resident),setActivitySeat:vi.fn(),setCupGrip} as unknown as TwinEngine;
  const reading: TwinCup = {subject:"cup_3",id:"table",support:"dining_table",surface:"top",capturedAt:1000100,
    fact:{kind:"relation",relation:{subject:"cup_3",relation:"placed_on",object:"dining_table",place:"kitchen"}}};
  const screen = render(<SurfaceObservations engine={engine} evidence={{cups:[reading],grip:true}}/>);
  const cup = scene.getObjectByName("cup_3");
  expect(cup?.position.toArray()).toEqual([1,.8,2]);
  expect(contactPoints).toHaveBeenCalledWith("table","top",expect.any(Number));
  expect(cup?.children.map(part => part instanceof THREE.Mesh && part.geometry.type)).toEqual(["LatheGeometry","TorusGeometry"]);
  expect(new THREE.Box3().setFromObject(cup!).min.y).toBeCloseTo(.8);
  expect(screen.queryByRole("complementary",{name:"컵 관찰"})).toBeNull();
  // The cup the camera holder grips goes to the robot's hand: the engine shows it only where the robot's grip is drawn.
  const gripped = scene.getObjectByName("cup");
  expect(gripped?.visible).toBe(false);
  expect(setCupGrip).toHaveBeenLastCalledWith(gripped,{holder:"cloid"});
  screen.rerender(<SurfaceObservations engine={engine} evidence={{grip:true,gripSubject:"cup_3",cups:[]}}/>);
  expect(scene.getObjectByName("cup")).toBeUndefined();
  expect(setCupGrip).toHaveBeenLastCalledWith(scene.getObjectByName("cup_3"),{holder:"cloid"});
  expect(scene.children.some(child => child.visible)).toBe(false);
  expect(screen.queryByRole("complementary",{name:"컵 관찰"})).toBeNull();
  expect(screen.container.querySelector("video, canvas")).toBeNull();
  screen.rerender(<SurfaceObservations engine={engine} evidence={{cups:[{...reading,id:"missing",surface:"basin"}],person:[4,5]}}/>);
  expect(scene.getObjectByName("cup_3")).toBeUndefined();
  expect(setCupGrip.mock.lastCall?.[1]).toBeNull();
  expect(scene.getObjectByName("거주자 위치")?.position.toArray()).toEqual([4,.012,5]);
  expect(scene.getObjectByName("거주자")?.visible).toBe(false);
  screen.rerender(<SurfaceObservations engine={engine} evidence={{}}/>);
  expect(scene.children.some(child => child.visible)).toBe(false);
  resident.dispose();
});

it("preserves a numbered cup's representative point when another cup leaves and returns", () => {
  const scene = new THREE.Scene();
  const points = [[1,.8,2],[1,.8,2.12],[1,.8,1.88]];
  const engine = {scene,requestRender:vi.fn(),setActivitySeat:vi.fn(),
    contactPoints:(_id: string,_surface: string,count: number) => points.slice(0,count)} as unknown as TwinEngine;
  const frame = (...subjects: string[]) => <SurfaceObservations engine={engine} evidence={{
    cups:subjects.map((subject): TwinCup => ({subject,id:"table",support:"dining_table",surface:"top",capturedAt:null,
      fact:{kind:"relation",relation:{subject,relation:"placed_on",object:"dining_table",place:"kitchen"}}})),
  }}/>;
  const at = (subject: string) => scene.getObjectByName(subject)?.position.toArray();
  const {rerender} = render(frame("cup_2","cup_3"));
  const original = at("cup_3");
  expect(original).toBeDefined();
  expect(at("cup_2")).not.toEqual(original);
  rerender(frame("cup_3"));
  expect(at("cup_2")).toBeUndefined();
  expect(at("cup_3")).toEqual(original);
  rerender(frame("cup_2","cup_3"));
  expect(at("cup_3")).toEqual(original);
  rerender(frame("cup_1"));
  expect(at("cup_1")).toEqual(points[0]);
  const largeId = "cup_999999999999999999999";
  rerender(frame(largeId));
  expect(at(largeId)).toEqual(points[2]);
});

it("selects the occupied seat for an activity shot and clears the selection afterwards", () => {
  const seat = new THREE.Group();
  const setActivitySeat = vi.fn<TwinEngine["setActivitySeat"]>();
  const engine = {find: (id: string) => id === "chair" ? seat : null,anchor: () => [1,.44,2],
    setActivitySeat,setResident:vi.fn()} as unknown as TwinEngine;
  const evidence = {resident:{id:"chair",posture:"seated" as const,label:"식탁 의자"}};
  const screen = render(<SurfaceObservations engine={engine} evidence={evidence}/>);
  const selected = () => setActivitySeat.mock.calls.map(([seat]) => seat);
  expect(selected()).toEqual([null]);
  screen.rerender(<SurfaceObservations engine={engine} evidence={evidence} showActivitySeat/>);
  expect(selected().at(-1)).toBe("chair");
  screen.rerender(<SurfaceObservations engine={engine} evidence={evidence}/>);
  expect(selected().at(-1)).toBeNull();
});

it("finds a level contact inside a basin and a different contact on a counter with an opening", () => {
  const mat = new THREE.MeshBasicMaterial();
  const slab = (x: number,y: number,width: number) => {
    const part = new THREE.Mesh(new THREE.BoxGeometry(width,.02,.6),mat);
    part.position.set(x,y,0);
    return part;
  };
  const rim = [slab(-.33,.89,.34),slab(.33,.89,.34)];
  const counter = new THREE.Group();
  counter.add(...rim);
  const basin = new THREE.Group();
  basin.add(...rim.map(part => part.clone()),slab(0,.65,.4));
  const [inside] = surfaceContacts(basin,1);
  expect(inside).toEqual([0,expect.closeTo(.66),0]);
  const onTop = surfaceContacts(counter,2);
  expect(onTop).toHaveLength(2);
  expect(onTop.every(([x,y]) => Math.abs(x) >= .16 && Math.abs(y-.9) < .001)).toBe(true);
});

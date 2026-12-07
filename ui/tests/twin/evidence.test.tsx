import { cleanup, fireEvent, render, within } from "@testing-library/react";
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
  const setDetailView = vi.fn();
  const renderer = {domElement:document.createElement("canvas")};
  const resident = new ResidentView({scene, load:async () => ({scene:new THREE.Group()}), requestRender});
  const engine = {scene,contactPoints,renderer,requestRender,setDetailView,setResident:resident.set.bind(resident)} as unknown as TwinEngine;
  vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(DOMRect.fromRect({width:200,height:112}));
  const reading: TwinCup = {subject:"cup_3",id:"table",support:"dining_table",surface:"top",capturedAt:1000100,
    fact:{kind:"relation",relation:{subject:"cup_3",relation:"placed_on",object:"dining_table",place:"kitchen"}}};
  const screen = render(<SurfaceObservations engine={engine} showCupDetail evidence={{cups:[reading],grip:true}}/>);
  const cup = scene.getObjectByName("cup_3");
  expect(cup?.position.toArray()).toEqual([1,.8,2]);
  expect(contactPoints).toHaveBeenCalledWith("table","top",expect.any(Number));
  expect(cup?.children.map(part => part instanceof THREE.Mesh && part.geometry.type)).toEqual(["LatheGeometry","TorusGeometry"]);
  expect(new THREE.Box3().setFromObject(cup!).min.y).toBeCloseTo(.8);
  const detail = within(screen.getByRole("complementary",{name:"컵 관찰"}));
  expect(detail.getByRole("img",{name:"컵 3 확대 · 식탁 위"})).toBeVisible();
  expect(detail.getByText("표면 내 대표 위치")).toBeVisible();
  expect(detail.getByText(/^촬영 /)).toHaveAttribute("datetime",new Date(1000100).toISOString());
  expect(setDetailView).toHaveBeenLastCalledWith(expect.objectContaining({camera:expect.any(THREE.PerspectiveCamera)}));
  fireEvent.click(detail.getByRole("button",{name:"컵 확대 닫기"}));
  expect(detail.queryByRole("img")).toBeNull();
  expect(setDetailView).toHaveBeenLastCalledWith(null);
  expect(scene.getObjectByName("cup_3")).toBe(cup);
  fireEvent.click(detail.getByRole("button",{name:"컵 확대 보기"}));
  expect(detail.getByRole("img")).toBeVisible();
  screen.rerender(<SurfaceObservations engine={engine} showCupDetail evidence={{grip:true,cups:[]}}/>);
  expect(scene.children.some(child => child.visible)).toBe(false);
  expect(screen.queryByRole("complementary",{name:"컵 관찰"})).toBeNull();
  expect(screen.container.querySelector("video, canvas")).toBeNull();
  screen.rerender(<SurfaceObservations engine={engine} showCupDetail evidence={{cups:[{...reading,id:"missing",surface:"basin"}],person:[4,5]}}/>);
  expect(scene.getObjectByName("cup_3")).toBeUndefined();
  expect(scene.getObjectByName("거주자 위치")?.position.toArray()).toEqual([4,.012,5]);
  expect(scene.getObjectByName("거주자")?.visible).toBe(false);
  screen.rerender(<SurfaceObservations engine={engine} showCupDetail evidence={{}}/>);
  expect(scene.children.some(child => child.visible)).toBe(false);
  resident.dispose();
});

it("preserves a numbered cup's representative point when another cup leaves and returns", () => {
  const scene = new THREE.Scene();
  const points = [[1,.8,2],[1,.8,2.12],[1,.8,1.88]];
  const engine = {scene,requestRender:vi.fn(),contactPoints:(_id: string,_surface: string,count: number) => points.slice(0,count)} as unknown as TwinEngine;
  const frame = (...subjects: string[]) => <SurfaceObservations engine={engine} showCupDetail={false} evidence={{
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

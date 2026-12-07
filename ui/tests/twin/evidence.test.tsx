import { cleanup, render } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { SurfaceObservations } from "../../src/twin/3d/observations";
import type { TwinEngine } from "../../src/twin/3d/engine";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("uses only existing support geometry and measured floor positions, and removes stale observations", () => {
  const scene = new THREE.Scene();
  const anchor = vi.fn((id: string) => id === "table" ? [1, .8, 2] : null);
  const engine = { scene, anchor, requestRender: vi.fn() } as unknown as TwinEngine;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const screen = render(<SurfaceObservations engine={engine} evidence={{cup:{id:"table",surface:"top"}}}/>);
  const cup = scene.getObjectByName("컵 · 식탁");
  expect(cup?.position.x).toBe(1);
  expect(cup?.position.z).toBe(2);
  expect(anchor).toHaveBeenCalledWith("table","top");
  expect((cup as THREE.Sprite).material.depthTest).toBe(true);
  expect(screen.container.querySelector("[data-slot=status-label]")).toHaveTextContent("컵 · 식탁");
  screen.rerender(<SurfaceObservations engine={engine} evidence={{grip:true,cup:{id:"table",surface:"top"}}}/>);
  expect(scene.children).toHaveLength(0);
  expect(screen.container.querySelector("video, canvas")).toBeNull();
  screen.rerender(<SurfaceObservations engine={engine} evidence={{cup:{id:"missing",surface:"basin"},person:[4,5]}}/>);
  expect(scene.getObjectByName("컵 · 식탁")).toBeUndefined();
  expect(scene.getObjectByName("컵 · 싱크대")).toBeUndefined();
  expect(scene.getObjectByName("거주자 · 관찰 위치")?.position.toArray()).toEqual([4,0,5]);
  screen.rerender(<SurfaceObservations engine={engine}/>);
  expect(scene.children).toHaveLength(0);
});

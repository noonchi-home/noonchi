// @vitest-environment node
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { TwinEngine, type EngineIo } from "../../src/twin/3d/engine";
import home from "../../../twin/homes/mokryeon_180b/scene.json";
import manifest from "../../../twin/homes/mokryeon_180b/bake/manifest.json";
import type { TwinEye } from "../../src/twin/3d/Twin3D";

const initial: TwinEye = { position: [10.84, 2.54], height_m: 1.15, yaw_deg: 117 };
afterEach(() => vi.unstubAllGlobals());

async function start(eye?: TwinEye) {
  let next: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { next = cb; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { next = undefined; });
  const root = new THREE.Group();
  function part(name: string, parent: THREE.Object3D = root) {
    const g = new THREE.Group(); g.name = name; parent.add(g); return g;
  }
  const wall = part("wall_" + home.plan.walls[0]!.id);
  const upper = part("wall_" + home.plan.walls[0]!.id + "_upper", wall);
  upper.userData.part = "upper";
  const chair = part(home.objects.find(o => o.type === "dining_chair")!.id);
  const panel = part("wardrobe_0358a8fe_door_1_upper", part("wardrobe_0358a8fe"));
  const leaf = part("door_entry_leaf_body", part("door_entry"));
  const rail = part(Object.values(manifest.view.rails)[0]!);
  const body = part("robot");
  const render = vi.fn();
  const renderer = { setPixelRatio() {}, setSize() {}, shadowMap: {}, info: { reset() {} },
    capabilities: { getMaxAnisotropy: () => 1 }, compileAsync: async () => {}, render, dispose() {}, forceContextLoss() {} };
  const io: EngineIo = {
    renderer: () => renderer as unknown as THREE.WebGLRenderer,
    json: async <T,>(url: string) => (url.endsWith("manifest.json") ? manifest : { scene: home }) as T,
    gltf: async () => ({ scene: root }), texture: async () => new THREE.Texture(),
  };
  const engine = await TwinEngine.load({canvas: {} as HTMLCanvasElement, home: "mokryeon_180b", box: {width: 800, height: 450}, dpr: 1, eye, io});
  return { engine, render, chair, leaf, panel, upper, rail, body, tick: () => { const cb=next; next=undefined; cb?.(100); } };
}

it("renders from the registered indoor eye on the first frame, through turns and seeks", async () => {
  const { engine, render, chair, leaf, panel, upper, rail, body, tick } = await start(initial);
  try {
    const camera = render.mock.lastCall![1] as THREE.PerspectiveCamera;
    expect(camera.isPerspectiveCamera).toBe(true);
    expect(camera.position.toArray()).toEqual([10.84, 1.15, 2.54]);
    expect(camera.near).toBeLessThanOrEqual(.05);
    expect([chair, leaf, panel, upper].every(o => o.visible)).toBe(true);
    expect(rail.visible).toBe(false);
    expect(body.visible).toBe(false);
    engine.setFirstPersonPose({...initial, yaw_deg: 90, pitch_deg: 30});
    tick();
    const direction = camera.getWorldDirection(new THREE.Vector3());
    expect(direction.x).toBeCloseTo(0); expect(direction.y).toBeCloseTo(.5); expect(direction.z).toBeCloseTo(Math.sqrt(3)/2);
    engine.setArchiveTime(15000);
    engine.setFirstPersonPose({...initial, position:[3,4], yaw_deg:180});
    tick();
    expect(camera.position.toArray()).toEqual([3,1.15,4]);
    engine.setArchiveTime(1000);
    engine.setFirstPersonPose(initial);
    engine.resize({width:600,height:600});
    tick();
    expect(camera.position.toArray()).toEqual([10.84,1.15,2.54]);
    expect(camera.aspect).toBe(1);
    expect(render.mock.calls.every(([scene])=>scene===engine.scene)).toBe(true);
  } finally { engine.dispose(); }
});

it("keeps the existing fixed orthographic house view when no eye is supplied", async () => {
  const { engine, render, chair, body } = await start();
  try {
    expect(render.mock.lastCall![1]).toBeInstanceOf(THREE.OrthographicCamera);
    expect(chair.visible).toBe(false);
    expect(body.visible).toBe(true);
  } finally { engine.dispose(); }
});

it("switches both camera modes without rebuilding the room or resetting its actors", async () => {
  const { engine, render, chair, upper, body, tick } = await start();
  try {
    expect(chair.visible).toBe(false);
    engine.setActivitySeat(chair.name);
    expect(chair.visible).toBe(true);
    engine.setFirstPersonPose({...initial, yaw_deg: 0, pitch_deg: 0});
    tick();
    expect(render.mock.lastCall![0]).toBe(engine.scene);
    expect(render.mock.lastCall![1]).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(chair.visible).toBe(true);
    expect(upper.visible).toBe(true);
    expect(body.visible).toBe(false);
    engine.setFirstPersonPose(null);
    tick();
    expect(render.mock.lastCall![0]).toBe(engine.scene);
    expect(render.mock.lastCall![1]).toBeInstanceOf(THREE.OrthographicCamera);
    expect(chair.visible).toBe(true);
    engine.setActivitySeat(null);
    expect(chair.visible).toBe(false);
    expect(body.visible).toBe(true);
  } finally { engine.dispose(); }
});

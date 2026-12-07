import { expect, it, vi } from "vitest";
import { Vector3, type Mesh, type Scene, type PerspectiveCamera, type WebGLRenderer } from "three";
import { CaptureSurface, depthSample } from "../../src/twin/3d/capture-surface";

it("uses only a recent depth observation at or before the decoded frame, including a backward seek", () => {
  const times=[0,200,800];
  expect([0,220,500,850,180].map(ms=>depthSample(times,ms))).toEqual([0,1,-1,2,0]);
});

it.each([[816, 534], [1160, 525], [960, 540]])("fills the %i × %i twin with a centered camera frame", (width, height) => {
  const video = document.createElement("video");
  Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 }, readyState: { value: 2 } });
  const surface = new CaptureSurface(video, { width: 2, height: 2, columns: 1, times: [0], pixels: new Uint8Array(4) }, () => {});
  const render = vi.fn((scene: Scene, camera: PerspectiveCamera) => {
    camera.updateMatrixWorld();
    const positions = (scene.children[0] as Mesh).geometry.getAttribute("position");
    const corner = new Vector3().fromBufferAttribute(positions, 0).project(camera);
    const opposite = new Vector3().fromBufferAttribute(positions, 3).project(camera);
    expect(-corner.x).toBeGreaterThanOrEqual(0.9999);
    expect(corner.y).toBeGreaterThanOrEqual(0.9999);
    expect(Math.min(-corner.x, corner.y)).toBeCloseTo(1);
    expect(corner.x + opposite.x).toBeCloseTo(0);
    expect(corner.y + opposite.y).toBeCloseTo(0);
  });
  try {
    surface.draw({ render } as unknown as WebGLRenderer, width, height);
    expect(render).toHaveBeenCalledOnce();
  } finally { surface.dispose(); }
});

it("preserves source framing and shows different parallax for near and far surfaces on the same video", () => {
  const video=document.createElement("video");
  Object.defineProperties(video,{videoWidth:{value:1920},videoHeight:{value:1080},readyState:{value:2}});
  const surface=new CaptureSurface(video,{width:3,height:2,columns:1,times:[0],pixels:new Uint8Array([0,130,255,0,130,255])},()=>{});
  const render=vi.fn((scene:Scene,camera:PerspectiveCamera)=>{
    camera.updateMatrixWorld();
    const pos=(scene.children[0] as Mesh).geometry.getAttribute("position");
    return [0,1,2].map(i=>new Vector3().fromBufferAttribute(pos,i).project(camera).x);
  });
  const renderer={render} as unknown as WebGLRenderer;
  try {
    surface.draw(renderer,960,540);
    const ref=render.mock.results[0]!.value!;
    expect(ref[0]).toBeCloseTo(-1);
    expect(ref[2]).toBeCloseTo(1);
    surface.setSide(true);
    surface.draw(renderer,960,540);
    const side=render.mock.results[1]!.value!;
    expect(ref[2]!-side[2]!).toBeGreaterThan(3*(ref[0]!-side[0]!));
    expect(video.parentElement).toBeNull();
  } finally { surface.dispose(); }
});

import * as THREE from "three";
import { scene3d } from "../../../../src/design/tokens";

interface DepthFile {
  version: number; film: string; width: number; height: number; columns: number; times: number[]; png: string;
}
export interface SurfaceDepth {
  width: number; height: number; columns: number; times: readonly number[]; pixels: Uint8Array;
}

export async function readSurfaceDepth(value: DepthFile, film: string): Promise<SurfaceDepth> {
  if (value.version !== 1 || value.film !== film || value.width !== 96 || value.height !== 54 || value.columns !== 16 ||
    !Array.isArray(value.times) || !value.times.length || value.times.length > 16384 ||
    value.times.some((ms,i,t) => !Number.isSafeInteger(ms) || ms < 0 || (i > 0 && ms <= t[i-1]!))) throw Error("Invalid depth timeline");
  const w = value.width * value.columns, h = Math.ceil(value.times.length/value.columns)*value.height;
  const img = new Image();
  img.src = "data:image/png;base64," + value.png;
  await img.decode();
  if (img.width !== w || img.height !== h) throw Error("Invalid depth atlas");
  const buffer = document.createElement("canvas");
  buffer.width = w; buffer.height = h;
  const ctx = buffer.getContext("2d", {willReadFrequently:true});
  if (!ctx) throw Error("Depth atlas unavailable");
  ctx.drawImage(img,0,0);
  const rgba = ctx.getImageData(0,0,w,h).data, pixels = new Uint8Array(w*h);
  for (let i=0; i<pixels.length; i++) pixels[i] = rgba[i*4]!;
  return {width:value.width,height:value.height,columns:value.columns,times:value.times,pixels};
}

export function depthSample(times: readonly number[], ms: number) {
  let lo=0, hi=times.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (times[mid]!<=ms) lo=mid+1;
    else hi=mid;
  }
  const i=lo-1;
  return i>=0 && ms-times[i]!<=250 ? i : -1;
}

const sourceHalfHeight = Math.tan(THREE.MathUtils.degToRad(20));

/** Camera-local surface. Depth units and the inspection offset are relative to this frame. */
export class CaptureSurface {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40,1,.02,12);
  private readonly texture: THREE.VideoTexture;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private sample = -1;
  private frame = 0;
  private mediaMs: number | null = null;
  private side = false;
  private readonly change: () => void;
  constructor(private video: HTMLVideoElement, private depth: SurfaceDepth, private redraw: () => void) {
    this.geometry = new THREE.PlaneGeometry(2,2,depth.width-1,depth.height-1);
    this.texture = new THREE.VideoTexture(video);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.material = new THREE.MeshBasicMaterial({map:this.texture,toneMapped:false,side:THREE.DoubleSide});
    const mesh = new THREE.Mesh(this.geometry,this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.scene.background = new THREE.Color(scene3d.groundShade);
    this.change = () => { this.mediaMs=null; this.redraw(); };
    video.addEventListener("seeked",this.change);
    video.addEventListener("loadeddata",this.change);
    if (video.requestVideoFrameCallback) {
      const next: VideoFrameRequestCallback = (_,frame) => {
        this.mediaMs=frame.mediaTime*1000; this.redraw();
        this.frame=video.requestVideoFrameCallback(next);
      };
      this.frame=video.requestVideoFrameCallback(next);
    } else video.addEventListener("timeupdate",this.change);
  }
  setSide(value: boolean) { this.side=value; this.redraw(); }
  draw(renderer: THREE.WebGLRenderer, w: number, h: number) {
    if (!w || !h) return;
    if (this.video.readyState < 2 || this.video.seeking) {
      this.scene.children[0]!.visible=false;
      renderer.render(this.scene,this.camera);
      return;
    }
    const i = depthSample(this.depth.times,this.mediaMs ?? this.video.currentTime*1000);
    this.scene.children[0]!.visible=i>=0;
    const aspect=this.video.videoWidth/this.video.videoHeight;
    if (i>=0 && i!==this.sample) {
      const {width,height,columns,pixels}=this.depth;
      const pitch=width*columns, origin=(i%columns)*width+Math.floor(i/columns)*height*pitch;
      const pos=this.geometry.getAttribute("position");
      for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
        const z=1/(.25+pixels[origin+y*pitch+x]!/255);
        pos.setXYZ(y*width+x,(2*x/(width-1)-1)*sourceHalfHeight*aspect*z,(1-2*y/(height-1))*sourceHalfHeight*z,-z);
      }
      pos.needsUpdate=true;
      this.sample=i;
    }
    this.camera.aspect=w/h;
    const visibleHalfHeight = sourceHalfHeight * Math.min(1, aspect / this.camera.aspect);
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(visibleHalfHeight));
    this.camera.position.x=this.side ? .04 : 0;
    this.camera.updateProjectionMatrix();
    renderer.render(this.scene,this.camera);
  }
  dispose() {
    if (this.frame) this.video.cancelVideoFrameCallback(this.frame);
    for (const event of ["seeked","loadeddata","timeupdate"]) this.video.removeEventListener(event,this.change);
    this.texture.dispose(); this.material.dispose(); this.geometry.dispose();
  }
}

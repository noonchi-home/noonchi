// 지도 카메라(그림 픽셀 가운데 + 배율) ↔ three 정사영 틀, 판 transform, 움직임 곡선.
// 정사영이라 카메라 확대·이동은 화면 위 판의 2D 변환(translate·scale)과 같다.
import * as THREE from "three";
import { basis, planToPixel, type OrthoCamera } from "./projection";

export interface MapCamera { cx: number; cy: number; scale: number; azimuth?: number; elevation?: number }
export interface Box { width: number; height: number }
export interface TwinEye {
  position: readonly [number, number];
  yaw_deg: number;
  height_m: number;
  pitch_deg?: number;
}

const MAP_SCALE = 1.25;

export function mapProjection(view: OrthoCamera, {azimuth, elevation}: Pick<MapCamera,"azimuth"|"elevation">): OrthoCamera {
  return azimuth === undefined && elevation === undefined ? view
    : {...view,azimuth:azimuth ?? view.azimuth,elevation:elevation ?? view.elevation};
}

export function scaleMapCamera(view: OrthoCamera, camera: MapCamera): MapCamera {
  const [x, y] = planToPixel(mapProjection(view,camera), [view.target[0], -view.target[1]]);
  return {
    ...camera,
    cx: x + (camera.cx - x) / MAP_SCALE,
    cy: y + (camera.cy - y) / MAP_SCALE,
    scale: camera.scale * MAP_SCALE,
  };
}

export function placeEyeCamera(camera: THREE.PerspectiveCamera, eye: TwinEye): void {
  camera.position.set(eye.position[0], eye.height_m, eye.position[1]);
  camera.rotation.set(THREE.MathUtils.degToRad(eye.pitch_deg ?? 0), -THREE.MathUtils.degToRad(90 + eye.yaw_deg), 0, "YXZ");
  camera.updateMatrixWorld();
}
export const CAMERA_MS = 380;
/** Blender 좌표 → three(x, 높이, −y). */
const b2t = ([x, y, z]: [number, number, number]) => new THREE.Vector3(x, z, -y);
/** 구운 보기가 바라보는 점(three 좌표). */
export const viewTarget = (v: OrthoCamera) => b2t(v.target);

/** 지도 카메라가 보는 그림 네모를 카메라 면(m) 틀로. 그림 1px = orthoScale / width m, shift는 orthoScale 몫. */
export function frustumOf(v: OrthoCamera, c: MapCamera, box: Box) {
  const m = v.orthoScale / v.width;
  const hw = box.width / (2 * c.scale);
  const hh = box.height / (2 * c.scale);
  const a = (u: number) => (u - v.width / 2) * m + v.shiftX * v.orthoScale;
  const b = (y: number) => (v.height / 2 - y) * m + v.shiftY * v.orthoScale;
  return { left: a(c.cx - hw), right: a(c.cx + hw), top: b(c.cy - hh), bottom: b(c.cy + hh) };
}

/** 구운 보기 방향(방위·고도)에서 바라보는 점을 향하는 정사영 카메라를 지도 카메라 틀로 놓는다. */
export function placeCamera(cam: THREE.OrthographicCamera, v: OrthoCamera, c: MapCamera, box: Box): void {
  Object.assign(cam, frustumOf(v, c, box), { near: 1, far: 200 });
  const target = b2t(v.target);
  const direction = mapProjection(v,c);
  cam.position.copy(target).add(b2t(basis(direction).toward).multiplyScalar(60));
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
}

/** three 좌표 [x, 높이, z] → 상자 안 화면 자리(px, 왼쪽 위 0,0). */
export function projectThree(cam: THREE.Camera, box: Box, [x, h, z]: [number, number, number]) {
  const p = new THREE.Vector3(x, h, z).project(cam);
  return { x: ((p.x + 1) / 2) * box.width, y: ((1 - p.y) / 2) * box.height };
}

/** 그림 픽셀 [u, v] → 상자 안 화면 자리. */
export const screenOf = (c: MapCamera, box: Box, [u, v]: [number, number]) => ({ x: box.width / 2 + (u - c.cx) * c.scale, y: box.height / 2 + (v - c.cy) * c.scale });
/** 그림 픽셀 판(왼쪽 위 0,0, transform-origin 0 0)을 지도 카메라에 맞추는 CSS transform. */
export const plateTransform = (c: MapCamera, box: Box) => `translate(${box.width / 2 - c.cx * c.scale}px, ${box.height / 2 - c.cy * c.scale}px) scale(${c.scale})`;

/** 두 지도 카메라 사이(t 0~1). 판 transform의 translate·scale을 곧게 잇는다. */
export function between(a: MapCamera, b: MapCamera, box: Box, t: number, view?: OrthoCamera): MapCamera {
  if (t <= 0) return a;
  if (t >= 1) return b;
  let azimuth = a.azimuth ?? b.azimuth;
  let elevation = a.elevation ?? b.elevation;
  if (view && (a.azimuth !== b.azimuth || a.elevation !== b.elevation)) {
    const from = mapProjection(view,a), to = mapProjection(view,b);
    const degrees = THREE.MathUtils.euclideanModulo(to.azimuth-from.azimuth+180,360)-180;
    azimuth = from.azimuth + degrees*t;
    elevation = THREE.MathUtils.lerp(from.elevation,to.elevation,t);
    const turned = {...view,azimuth,elevation};
    // Keep the pan centered on the same world points as the projection turns.
    const reproject = (frame: MapCamera, projection: OrthoCamera) => {
      const {right,up} = basis(projection);
      const m = view.orthoScale / view.width;
      const u = (frame.cx - view.width / 2) * m + view.shiftX * view.orthoScale;
      const v = ((view.height / 2 - frame.cy) * m + view.shiftY * view.orthoScale) / Math.max(1e-9,up[0] ** 2 + up[1] ** 2);
      const [cx,cy] = planToPixel(turned,[view.target[0] + right[0]*u + up[0]*v, -(view.target[1] + right[1]*u + up[1]*v)],view.target[2]);
      return {...frame,cx,cy};
    };
    a = reproject(a,from);
    b = reproject(b,to);
  }
  const T = (c: MapCamera) => [box.width / 2 - c.cx * c.scale, box.height / 2 - c.cy * c.scale] as const;
  const [ax, ay] = T(a); const [bx, by] = T(b);
  const s = a.scale + (b.scale - a.scale) * t;
  const x = ax + (bx - ax) * t; const y = ay + (by - ay) * t;
  return { scale: s, cx: (box.width / 2 - x) / s, cy: (box.height / 2 - y) / s,
    ...(azimuth !== undefined && {azimuth}), ...(elevation !== undefined && {elevation}) };
}

/** cubic-bezier(0.22, 1, 0.36, 1)(대시보드 motion EASE와 같은 곡선). */
export function ease(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = [0.22, 1, 0.36, 1];
  const f = (u: number, p1: number, p2: number) => 3 * (1 - u) ** 2 * u * p1 + 3 * (1 - u) * u * u * p2 + u ** 3;
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 30; i++) { u = (lo + hi) / 2; if (f(u, x1, x2) < t) lo = u; else hi = u; }
  return f(u, y1, y2);
}

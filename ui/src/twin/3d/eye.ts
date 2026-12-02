// 대시보드 트윈의 맞춘 눈 표시: 보는 방향 시야각 부채꼴.
// 평면 (x, y) → three (x, 높이, y). 부채꼴은 눈 높이 height_m(서버 카메라 원점 [x, height_m, y]처럼 트윈 높이 0 기준) 수평면에 눕는다.
// 꼭짓점이 눈 자리, 가운데 방향이 yaw(0 = +x, 90 = +y), 펼친 각이 영상 카메라 가로 시야각이다(pitch는 쓰지 않는다). 맞춘 눈만 보이고 null·추정 눈이면 숨긴다.
// 꼭짓점에서 진하고 멀어질수록 옅어져 호에서 투명하다(정점 알파 1 → 0).
// 깊이를 보지 않고 집 그림 위에 그려서 벽에 가려지지 않는다.
// 그리는 자리만 보정한다(guide, walk.ts): 눈 자리를 방 안·벽에서 떨어진 자리로 옮기고, 새 자리까지는 문·트인 경계를 지나는 길로 걸어간다(tick).
// 눈 자세 값(World State·판정이 쓰는 것)은 바꾸지 않는다. 거의 같은 눈(2 cm·1° 안)이면 그대로 둬서 집을 다시 그리지 않는다.
// 색은 토큰만: viz.cone(ok·limited).
import * as THREE from "three";
import type { EyeEvent, Plan2 } from "../../../../src/contract/events.ts";
import { viz } from "../../../../src/design/tokens.ts";
import { planToPixel, type OrthoCamera } from "./projection";
import type { WalkGuide } from "./walk";

/** 영상 카메라(ui/src/phone/core/video-ar.js CAMERA)의 세로 시야각(도)과 가로 영상 비. 대시보드가 폰 모듈을 싣지 않게 값만 두고, 시험이 같은지 본다. */
const VIDEO_VFOV_DEG = 40;
const VIDEO_ASPECT = 16 / 9;
/** 시야각 부채꼴: 펼친 각(도, 영상 카메라 가로 시야각 ≈ 65.8°)·길이·벽 여유 거리(m), 꼭짓점 불투명도, 그리는 차례, 호를 나눈 칸 수. */
export const FAN = {
  spreadDeg: (2 * Math.atan(Math.tan((VIDEO_VFOV_DEG * Math.PI) / 360) * VIDEO_ASPECT) * 180) / Math.PI,
  length: 2, wallClearance: 0.11, opacity: 0.8, order: 10, segments: 32,
} as const;
/** 이만큼보다 덜 움직이면 그대로 둔다(m, 도). */
const STILL_M = 0.02;
const STILL_DEG = 1;
/** 그릴 자리로 걸어가는 빠르기(m/s)와, 멀면 이 시간(s) 안에 닿게 더 빨리 간다. */
const WALK_MPS = 1.5;
const CATCH_UP_S = 0.5;
/** 길이 이보다 길면(다시 맞춤·다시 붙음) 걷지 않고 바로 옮긴다(m). */
const JUMP_M = 12;
/** 한 그림에 걷는 시간 위(s). 화면이 멈췄다 돌아와도 한 번에 건너뛰지 않는다. */
const STEP_MAX_S = 0.1;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** 부채꼴 호 위 점(평면): 가운데 방향 yaw에서 off(도)만큼 돈 쪽으로 길이만큼 간 자리. */
export function fanRim(position: Plan2, yawDeg: number, offDeg: number): Plan2 {
  const a = rad(yawDeg + offDeg);
  return [position[0] + Math.cos(a) * FAN.length, position[1] + Math.sin(a) * FAN.length];
}

/**
 * 부채꼴이 구운 보기 그림에서 차지하는 상자(그림 px): 꼭짓점과 호를 다 담는 상자. 보는 방향(yaw)에 따라 달라진다.
 * 호는 그린 칸(FAN.segments)의 네 배로 나눈 점으로 잰다(그린 점을 모두 포함하고, 칸 사이 볼록한 만큼만 조금 크다).
 */
export function fanPixelBox(cam: OrthoCamera, eye: Pick<EyeEvent, "position" | "height_m" | "yaw_deg">): { x0: number; y0: number; x1: number; y1: number } {
  const n = FAN.segments * 4;
  const pts = [planToPixel(cam, eye.position, eye.height_m)];
  for (let i = 0; i <= n; i++) pts.push(planToPixel(cam, fanRim(eye.position, eye.yaw_deg, -FAN.spreadDeg / 2 + (FAN.spreadDeg * i) / n), eye.height_m));
  return {
    x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])),
    x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])),
  };
}

export interface EyeFan {
  /** 부채꼴(eye_fan). 처음에는 숨어 있다. */
  readonly group: THREE.Group;
  /** 맞춘 눈이면 보이고, null·추정 눈이면 숨긴다. 보이는 모양이 바뀌었거나 걸어갈 길이 생겼으면 true. */
  setEye(eye: EyeEvent | null): boolean;
  /** 그릴 자리로 걷는 한 칸(now: ms). 아직 걷는 중이면 true. */
  tick(now: number): boolean;
  /** 지금 그린 자리(평면). 숨었으면 null. */
  at(): Plan2 | null;
}

interface Pose { x: number; y: number; h: number; yaw: number; pitch: number; limited: boolean }

/** 두 방향(도)의 차이, 360° 둘레로. */
const turn = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
const still = (a: Pose, b: Pose) =>
  a.limited === b.limited && Math.hypot(a.x - b.x, a.y - b.y) < STILL_M && Math.abs(a.h - b.h) < STILL_M
  && turn(a.yaw, b.yaw) < STILL_DEG && Math.abs(a.pitch - b.pitch) < STILL_DEG;

/**
 * 시야각 부채꼴: 꼭짓점이 원점이고 가운데 방향이 +x인 수평(y = 0) 부채꼴. 0번 정점이 꼭짓점, 나머지가 호 위 점이다.
 * 정점 색 알파가 꼭짓점 1, 호 0이라 멀어질수록 옅어진다(색은 재질 색, 정점 색 RGB는 흰색). 깊이는 보지도 쓰지도 않는다.
 */
function viewFan(): { fan: THREE.Group; mat: THREE.MeshBasicMaterial } {
  const mat = new THREE.MeshBasicMaterial({ name: "fan", color: viz.cone.ok, vertexColors: true, transparent: true, opacity: FAN.opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  const n = FAN.segments;
  const position = [0, 0, 0];
  const color = [1, 1, 1, 1];
  const index: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = rad(-FAN.spreadDeg / 2 + (FAN.spreadDeg * i) / n);
    position.push(Math.cos(a) * FAN.length, 0, Math.sin(a) * FAN.length);
    color.push(1, 1, 1, 0);
    if (i < n) index.push(0, i + 1, i + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(color, 4));
  geometry.setIndex(index);
  const fan = new THREE.Group();
  fan.name = "eye_fan";
  const face = new THREE.Mesh(geometry, mat);
  face.name = "eye_fan_face";
  face.renderOrder = FAN.order;
  fan.add(face);
  return { fan, mat };
}

const gap = (a: Plan2, b: Plan2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 맞춘 눈 표시를 만든다. guide: 그릴 자리 보정(없으면 눈 자리 그대로, 바로 옮긴다). */
export function createEyeFan(o: { guide?: WalkGuide } = {}): EyeFan {
  const group = new THREE.Group();
  group.name = "cloid_eye";
  group.visible = false;
  const { fan, mat } = viewFan();
  group.add(fan);
  /** 마지막으로 받은 눈. */
  let shown: Pose | null = null;
  /** 지금 그린 자리와 앞으로 걸을 길. */
  let spot: Plan2 | null = null;
  let trail: Plan2[] = [];
  let tickAt: number | null = null;

  const poseOf = (eye: EyeEvent | null): Pose | null => {
    if (!eye || eye.estimated || !Array.isArray(eye.position)) return null;
    const [x, y] = eye.position;
    const { height_m: h, yaw_deg: yaw, pitch_deg: pitch } = eye;
    if (![x, y, h, yaw, pitch].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    return { x, y, h, yaw, pitch, limited: eye.tracking === "limited" };
  };
  const place = (p: Plan2) => {
    spot = p;
    if (shown) fan.position.set(p[0], shown.h, p[1]);
  };

  return {
    group,
    at: () => (spot ? [spot[0], spot[1]] : null),
    setEye(eye) {
      const p = poseOf(eye);
      if (!p) {
        if (!group.visible) return false;
        group.visible = false;
        shown = null;
        spot = null;
        trail = [];
        tickAt = null;
        return true;
      }
      if (shown && still(shown, p)) return false;
      shown = p;
      // +x를 yaw 쪽으로: y축으로 −yaw 돌리면 (cos yaw, 0, sin yaw)가 된다(수평 그대로)
      fan.rotation.set(0, -rad(p.yaw), 0);
      mat.color.set(p.limited ? viz.cone.limited : viz.cone.ok);
      const goal: Plan2 = o.guide ? o.guide.stand([p.x, p.y]) : [p.x, p.y];
      const way = spot && o.guide ? o.guide.path(spot, goal) : null;
      const far = way ? way.slice(1).reduce((sum, q, i) => sum + gap(way[i]!, q), 0) : Infinity;
      if (!spot || !way || far > JUMP_M) {
        trail = [];
        tickAt = null;
        place(goal);
      } else {
        trail = way.slice(1);
        place(spot);
      }
      group.visible = true;
      return true;
    },
    tick(now) {
      if (!spot || !trail.length) { tickAt = null; return false; }
      const dt = tickAt === null ? 0 : Math.min(STEP_MAX_S, Math.max(0, (now - tickAt) / 1000));
      tickAt = now;
      let at: Plan2 = spot;
      const left = trail.reduce((sum, q, i) => sum + gap(i ? trail[i - 1]! : at, q), 0);
      let go = Math.max(WALK_MPS, left / CATCH_UP_S) * dt;
      while (trail.length && go > 0) {
        const next = trail[0]!;
        const d = gap(at, next);
        if (d <= go) { at = next; go -= d; trail.shift(); continue; }
        at = [at[0] + ((next[0] - at[0]) / d) * go, at[1] + ((next[1] - at[1]) / d) * go];
        go = 0;
      }
      place(at);
      if (!trail.length) tickAt = null;
      return trail.length > 0;
    },
  };
}

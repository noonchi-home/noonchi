// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EyeEvent, Plan2 } from "../../../src/contract/events.ts";
import { viz } from "../../../src/design/tokens.ts";
import { floorPlanFrom, roomAt } from "../../../src/layout/route.ts";
import { CAMERA } from "../../src/phone/core/video-ar.js";
import { FAN, fanPixelBox, fanRim, createEyeFan, type EyeFan } from "../../src/twin/3d/eye";
import { MOKRYEON_MAP_CAMERA as CAM, planToPixel } from "../../src/twin/3d/projection";
import { walkGuide } from "../../src/twin/3d/walk";

const EYE: EyeEvent = { position: [3, 4], height_m: 1.4, yaw_deg: 30, pitch_deg: -25, tracking: "ok", at: "t" };
const file = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const SCENE = JSON.parse(readFileSync(file("../../../twin/apartment/scene.json"), "utf8")) as { plan: { walls: { a: Plan2 | null; b: Plan2 | null }[] } };
const FP = floorPlanFrom(SCENE);

const part = (d: EyeFan, name: string) => {
  d.group.updateMatrixWorld(true);
  const o = d.group.getObjectByName(name);
  if (!o) throw new Error(`${name} 없음`);
  return o;
};
const world = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
const meshes = (o: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  o.traverse((n) => { if (n instanceof THREE.Mesh) out.push(n); });
  return out;
};
const corners = (m: THREE.Mesh) => {
  m.updateMatrixWorld(true);
  const pos = m.geometry.getAttribute("position");
  return Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
};
const colorOf = (m: THREE.Mesh) => `#${(m.material as THREE.MeshBasicMaterial).color.getHexString()}`;

describe("맞춘 눈 표시(시야각 원뿔)", () => {
  it("처음과 null·추정 눈이면 숨고, 맞춘 눈이면 보인다", () => {
    const d = createEyeFan();
    expect(d.group.visible).toBe(false);
    d.setEye(null);
    expect(d.group.visible).toBe(false);
    d.setEye({ ...EYE, estimated: true });
    expect(d.group.visible).toBe(false);
    d.setEye(EYE);
    expect(d.group.visible).toBe(true);
    d.setEye({ ...EYE, estimated: true });
    expect(d.group.visible).toBe(false);
    d.setEye(EYE);
    d.setEye(null);
    expect(d.group.visible).toBe(false);
  });

  it("눈 층은 조명에 영향받지 않는 메시 하나를 그린다", () => {
    const d = createEyeFan();
    d.setEye(EYE);
    const eyeMeshes = meshes(d.group);
    expect(eyeMeshes).toHaveLength(1);
    expect(eyeMeshes[0]?.material).toBeInstanceOf(THREE.MeshBasicMaterial);
  });

  it("2D 부채꼴은 16:9 영상의 가로 시야각으로 2 m를 펼친다", () => {
    const h = (2 * Math.atan(Math.tan((CAMERA.fovDeg * Math.PI) / 360) * (16 / 9)) * 180) / Math.PI;
    expect(FAN.spreadDeg).toBeCloseTo(h, 6);
    expect(FAN.spreadDeg).toBeGreaterThan(65);
    expect(FAN.length).toBe(2);
  });

  it("눈 위치에서 yaw와 pitch 방향으로 영상 카메라의 가로·세로 시야각을 그린다", () => {
    const d = createEyeFan();
    const verticalHalfAngle = THREE.MathUtils.degToRad(CAMERA.fovDeg / 2);
    const horizontalHalfAngle = Math.atan(Math.tan(verticalHalfAngle) * 16 / 9);
    for (const [pos, yaw, pitch, h] of [[[3, 4], 30, -25, 1.4], [[6, 1], -120, 10, 1.2], [[1, 1], 180, -60, 0.9], [[3, 4], 90, -10, 1.15]] as const) {
      d.setEye({ ...EYE, position: [pos[0], pos[1]], yaw_deg: yaw, pitch_deg: pitch, height_m: h });
      d.group.updateMatrixWorld(true);
      const [face] = meshes(d.group);
      if (!face) throw new Error("시야 메시 없음");
      const apex = new THREE.Vector3(pos[0], h, pos[1]);
      const vertices = corners(face).map((v) => v.sub(apex));
      expect(vertices.filter((v) => v.length() < 1e-6)).toHaveLength(1);
      const rim = vertices.filter((v) => v.length() >= 1e-6);
      const azimuth = THREE.MathUtils.degToRad(yaw);
      const elevation = THREE.MathUtils.degToRad(pitch);
      const forward = new THREE.Vector3(Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.sin(azimuth) * Math.cos(elevation));
      const right = new THREE.Vector3(-Math.sin(azimuth), 0, Math.cos(azimuth));
      const up = new THREE.Vector3().crossVectors(right, forward);
      const horizontal = rim.map((v) => Math.atan2(v.dot(right), v.dot(forward)));
      const vertical = rim.map((v) => Math.atan2(v.dot(up), v.dot(forward)));
      for (const vertex of rim) {
        expect(vertex.dot(forward)).toBeCloseTo(0.9, 6);
      }
      expect(Math.min(...horizontal)).toBeCloseTo(-horizontalHalfAngle, 5);
      expect(Math.max(...horizontal)).toBeCloseTo(horizontalHalfAngle, 5);
      expect(Math.min(...vertical)).toBeCloseTo(-verticalHalfAngle, 5);
      expect(Math.max(...vertical)).toBeCloseTo(verticalHalfAngle, 5);
    }
  });

  it("원뿔은 꼭짓점에서 끝으로 이어지며 옅어지고 벽에 가려진다", () => {
    const d = createEyeFan();
    d.setEye(EYE);
    const [face] = meshes(d.group);
    if (!face || !(face.material instanceof THREE.MeshBasicMaterial)) throw new Error("시야 재질 없음");
    const color = face.geometry.getAttribute("color");
    expect(color.itemSize).toBe(4);
    const alpha = Array.from({ length: color.count }, (_, i) => color.getW(i));
    expect(alpha[0]).toBe(1);
    expect(alpha.slice(1).every((a) => a > 0 && a < 0.25)).toBe(true);
    expect(alpha.length).toBeGreaterThan(16);
    const mat = face.material;
    expect(mat.opacity).toBeLessThan(0.8);
    expect([mat.vertexColors, mat.transparent, mat.depthTest, mat.depthWrite, mat.side, face.renderOrder]).toEqual([true, true, true, false, THREE.DoubleSide, 10]);
  });

  it("tracking limited면 원뿔 색이 viz.cone.limited, ok면 viz.cone.ok다", () => {
    const d = createEyeFan();
    const [face] = meshes(d.group);
    if (!face) throw new Error("시야 메시 없음");
    d.setEye(EYE);
    expect(meshes(d.group).map(colorOf)).toEqual([viz.cone.ok]);
    d.setEye({ ...EYE, tracking: "limited" });
    expect(colorOf(face)).toBe(viz.cone.limited);
    d.setEye(EYE);
    expect(colorOf(face)).toBe(viz.cone.ok);
  });

  it("fanPixelBox가 2D 지도의 눈 위치와 부채꼴 호를 담는다", () => {
    for (const yaw of [0, 90, -135, 200, 262.2, 45]) {
      const eye = { ...EYE, yaw_deg: yaw };
      const box = fanPixelBox(CAM, eye);
      const points = [eye.position];
      for (let i = 0; i <= 360; i++) {
        points.push(fanRim(eye.position, yaw, -FAN.spreadDeg / 2 + FAN.spreadDeg * i / 360));
      }
      for (const point of points) {
        const [x, y] = planToPixel(CAM, point, eye.height_m);
        expect(x).toBeGreaterThanOrEqual(box.x0 - 0.01);
        expect(x).toBeLessThanOrEqual(box.x1 + 0.01);
        expect(y).toBeGreaterThanOrEqual(box.y0 - 0.01);
        expect(y).toBeLessThanOrEqual(box.y1 + 0.01);
      }
    }
    // 같은 자리·높이여도 보는 방향이 다르면 상자가 다르다
    const [a, b] = [fanPixelBox(CAM, { ...EYE, yaw_deg: 0 }), fanPixelBox(CAM, { ...EYE, yaw_deg: 180 })];
    expect(Math.abs(a.x0 - b.x0) + Math.abs(a.x1 - b.x1)).toBeGreaterThan(20);
  });

  it("거의 같은 눈(2 cm·1° 안)이면 다시 그리지 않고, 움직이거나 상태가 바뀌면 다시 그린다", () => {
    const d = createEyeFan();
    expect(d.setEye(null)).toBe(false);
    expect(d.setEye(EYE)).toBe(true);
    expect(d.setEye({ ...EYE, at: "t2" })).toBe(false);
    expect(d.setEye({ ...EYE, position: [3.01, 4.01] })).toBe(false);
    expect(d.setEye({ ...EYE, yaw_deg: 30.5, pitch_deg: -25.5, height_m: 1.41 })).toBe(false);
    expect(d.setEye({ ...EYE, position: [3.1, 4] })).toBe(true);
    expect(d.setEye({ ...EYE, position: [3.1, 4], yaw_deg: 33 })).toBe(true);
    expect(d.setEye({ ...EYE, position: [3.1, 4], yaw_deg: 33, tracking: "limited" })).toBe(true);
    expect(d.setEye({ ...EYE, position: [3.1, 4], yaw_deg: 33, tracking: "limited" })).toBe(false);
    expect(d.setEye({ ...EYE, estimated: true })).toBe(true);
    expect(d.setEye(null)).toBe(false);
  });

  it("yaw는 360° 둘레로 견준다(179°와 −179°는 2° 차이)", () => {
    const d = createEyeFan();
    d.setEye({ ...EYE, yaw_deg: 179.8 });
    expect(d.setEye({ ...EYE, yaw_deg: -179.8 })).toBe(false);
  });

  it("쓸 수 없는 값(NaN)이면 숨긴다", () => {
    const d = createEyeFan();
    d.setEye(EYE);
    d.setEye({ ...EYE, height_m: Number.NaN });
    expect(d.group.visible).toBe(false);
  });
});

describe("그리는 자리 보정(벽 뚫지 않기)", () => {
  const guide = walkGuide(SCENE, FAN.wallClearance);
  const feet = (d: EyeFan): Plan2 => { const p = world(part(d, "eye_cone")); return [p.x, p.z]; };
  const toWalls = (p: Plan2) => Math.min(...SCENE.plan.walls.flatMap((w) => {
    if (!w.a || !w.b) return [];
    const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1];
    const t = Math.min(1, Math.max(0, ((p[0] - w.a[0]) * dx + (p[1] - w.a[1]) * dy) / (dx * dx + dy * dy)));
    return [Math.hypot(p[0] - (w.a[0] + dx * t), p[1] - (w.a[1] + dy * t))];
  }));

  it("벽 속 눈이 와도 원뿔은 방 안에서 벽 여유 거리를 두고 눈 높이에 선다", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [7.2, 9], yaw_deg: 40 });
    const at = feet(d);
    expect(roomAt(FP, at)).not.toBeNull();
    expect(toWalls(at)).toBeGreaterThanOrEqual(0.06 + FAN.wallClearance - 1e-9);
    const apex = world(part(d, "eye_cone"));
    expect([apex.x, apex.z]).toEqual(at);
    expect(apex.y).toBe(1.4);
    expect(d.at()).toEqual(at);
  });

  it("처음 보이는 눈은 그 자리에 바로 선다(걷지 않는다)", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [6.5, 9] });
    expect(feet(d)).toEqual([6.5, 9]);
    expect(d.tick(0)).toBe(false);
  });

  it("거실에서 벽 너머 침실로 눈이 옮겨 가면 원뿔은 문을 지나며 벽에서 떨어져 있다", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [6.5, 9] });
    expect(d.setEye({ ...EYE, position: [8.5, 9] })).toBe(true);
    // 받자마자는 그대로 있고, 그림마다 조금씩 간다
    expect(feet(d)).toEqual([6.5, 9]);
    const seen: Plan2[] = [];
    let now = 1000, moving = true;
    for (let i = 0; i < 2000 && moving; i++) {
      moving = d.tick(now);
      now += 16;
      seen.push(feet(d));
    }
    expect(moving).toBe(false);
    expect(feet(d)).toEqual([8.5, 9]);
    // 한 그림에 멀리 뛰지 않는다
    for (let i = 1; i < seen.length; i++) expect(Math.hypot(seen[i]![0] - seen[i - 1]![0], seen[i]![1] - seen[i - 1]![1])).toBeLessThan(0.4);
    // 안방 문(7.78, 6.8)을 지난다
    expect(seen.some((p) => Math.hypot(p[0] - 7.78, p[1] - 6.8) < 0.15)).toBe(true);
    // 문 자리 말고는 벽 선에서 떨어져 있다(벽을 지나는 직선이면 거실·침실 사이 벽 x 7.2, y 9를 밟는다)
    for (const p of seen) expect(toWalls(p) > 0.15 || Math.hypot(p[0] - 7.78, p[1] - 6.8) < 0.45, `${p}`).toBe(true);
    expect(seen.some((p) => Math.abs(p[0] - 7.2) < 0.1 && p[1] > 7.3)).toBe(false);
  });

  it("같은 방 안 작은 움직임은 몇 그림 안에 따라간다", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [5, 9] });
    d.setEye({ ...EYE, position: [5.08, 9] });
    d.tick(0);
    d.tick(16);
    d.tick(32);
    d.tick(48);
    d.tick(64);
    expect(feet(d)[0]).toBeCloseTo(5.08, 6);
    expect(d.tick(80)).toBe(false);
  });

  it("아주 먼 새 자리(다시 맞춤)는 걷지 않고 바로 옮긴다", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [1.5, 10.5] });
    d.setEye({ ...EYE, position: [9.3, 0.9] });
    expect(feet(d)).toEqual([9.3, 0.9]);
    expect(d.tick(0)).toBe(false);
  });

  it("숨었다 다시 보이면 걷던 길을 버리고 새 자리에 바로 선다", () => {
    const d = createEyeFan({ guide });
    d.setEye({ ...EYE, position: [6.5, 9] });
    d.setEye({ ...EYE, position: [8.5, 9] });
    d.setEye(null);
    expect(d.at()).toBeNull();
    expect(d.tick(0)).toBe(false);
    d.setEye({ ...EYE, position: [5, 6] });
    expect(feet(d)).toEqual([5, 6]);
  });
});

it("uses the registered camera origin even when the live guide would offset it", () => {
  const eye = createEyeFan({guide: {stand: () => [5, 7], path: () => null}});
  eye.setEye({...EYE, position:[3.12, 4.24], yaw_deg:0, pitch_deg:0}, "registered");
  expect(eye.group.getObjectByName("eye_cone")?.position.toArray()).toEqual([3.12, EYE.height_m, 4.24]);
});

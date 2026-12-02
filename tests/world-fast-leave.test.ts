// 떠남 → 「사람 안 보임」 빠르게(2026-11-25 사용자 결정 D).
// 실제 영상 측정(worker1, 컵 영상 6판): 떠남 표시 → 사람 안 보임 5.5~6.3초 = YOLO가 마지막으로 사람을 본 때까지 1.5~2.3초 + 사라짐 확정 기다림 4.0초.
// - 사람이 있던 자리(발 자리)가 지금 화면 안이면 YOLO(0.1초마다)가 그 사람을 0.5초 이어 못 볼 때 사람 안 보임이다.
// - 그 자리가 화면 밖이거나 자리를 모르면 지금처럼 4초를 기다린다.
// - VLM 답은 기다리는 데 쓰지 않는다. 빠르게 안 보임이 된 뒤 찍힌 사진의 답에 사람이 있으면 그때 되돌린다.
import { describe, expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import { WorldState } from "../src/world/state/world.js";
import { AWAY_VIEW, LOOK_SIZE, LOOK_VIEW, engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";
import { poseOf } from "./helpers/poses.js";

const ws = () => new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [] });
/** 발이 화면 안인 사람(아랫변 350 < 360 × 0.98): 발 자리로 사람 자리를 안다. */
const PERSON = det("person", 0.9, [150, 20, 120, 330], 0);
const frame = (t: number, view = LOOK_VIEW) => engineFrame(`e${t}`, t, { view, jpeg: Buffer.from(String(t)) });

/** 0.1초마다 사람을 본다(보임 확정까지). */
function seen(w: WorldState, from: number, to: number) {
  for (let t = from; t <= to; t += 100) w.applyDetections(frame(t), [PERSON]);
}
/** 0.1초마다 아무도 못 본다. 처음 안 보임이 된 촬영 시각. */
function goneAt(w: WorldState, from: number, to: number, view = LOOK_VIEW): number | null {
  for (let t = from; t <= to; t += 100) {
    w.applyDetections(frame(t, view), []);
    if (!w.view(t).person.visible) return t;
  }
  return null;
}
const household = (people: number): SceneObservation => ({
  objects: [], observations: [],
  household: { seats: "clear", dining_food: "unknown", people: Array.from({ length: people }, (_, i) => ({ id: `p${i + 1}`, attention: "elsewhere" as const })) },
});
const look = { view: LOOK_VIEW, ...LOOK_SIZE, eye: [0, 0] as [number, number], fresh: true, person_ids: [], dets: [] };

describe("떠남 → 사람 안 보임", () => {
  it("사람이 있던 자리가 화면 안이면 YOLO가 0.5초 이어 못 볼 때 사람 안 보임이 된다", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(w.view(3000).person).toMatchObject({ visible: true });
    expect(w.view(3000).person.position).not.toBeNull();
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    expect(w.view(3600).person).toMatchObject({ visible: false, count: 0, since_ms: 3600 });
  });

  it("사용자가 떠난 뒤 시연자 손 상자(관절에 손목만)만 남아도 자리가 화면 안이면 0.5초 뒤 안 보임이다(사용자로 세는 사람만 본다)", () => {
    const w = ws();
    const face = poseOf({ 0: [210, 40, 0.9], 5: [180, 80, 0.9], 6: [240, 80, 0.9] }, PERSON.box);
    const HAND = det("person", 0.9, [0, 270, 100, 90], 0);
    const hand = poseOf({ 9: [50, 300, 0.9] }, HAND.box);
    for (let t = 0, i = 0; t <= 3000; t += 100, i++) w.applyDetections(frame(t), [PERSON], i % 3 === 0 ? [face] : undefined);
    expect(w.view(3000).person.visible).toBe(true);
    let gone: number | null = null;
    for (let t = 3100, i = 0; t <= 6000; t += 100, i++) {
      w.applyDetections(frame(t), [HAND], i % 3 === 0 ? [hand] : undefined);
      if (gone === null && !w.view(t).person.visible) gone = t;
    }
    expect(gone).toBe(3600);
    expect(w.view(6000).person.visible).toBe(false);
  });

  it("못 본 구간(person.vacant)은 안 보임이 된 뒤에도 자리가 화면 안이고 못 보는 동안 이어지고, 자리가 화면 밖이거나 다시 보면 없다(TV 규칙이 읽는다)", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(w.view(3000).person.vacant).toBeUndefined();
    goneAt(w, 3100, 4500);
    expect(w.view(4500).person.vacant).toMatchObject({ since_ms: 3100, room: "living" });
    w.applyDetections(frame(4600, AWAY_VIEW), []);
    expect(w.view(4600).person.vacant).toBeUndefined();
    w.applyDetections(frame(4700), []);
    expect(w.view(4700).person.vacant).toMatchObject({ since_ms: 4700 });
    w.applyDetections(frame(4800), [PERSON]);
    expect(w.view(4800).person.vacant).toBeUndefined();
  });

  it("폰을 반대로 돌려 사용자 자리가 화면 밖이면 out_of_view, 자리가 화면 안인데 못 보면 없다, 다시 보면 없다", () => {
    const away = ws();
    seen(away, 0, 3000);
    goneAt(away, 3100, 9000, AWAY_VIEW);
    expect(away.view(9000).person).toMatchObject({ visible: false, out_of_view: true });
    seen(away, 9100, 12_000);
    expect(away.view(12_000).person.out_of_view).toBeUndefined();
    const here = ws();
    seen(here, 0, 3000);
    goneAt(here, 3100, 4500);
    expect(here.view(4500).person.visible).toBe(false);
    expect(here.view(4500).person.out_of_view).toBeUndefined();
  });

  it("그 자리가 화면 밖이면(폰이 반대쪽을 봄) 지금처럼 4초를 기다린다", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000, AWAY_VIEW)).toBe(7000);
  });

  it("YOLO가 0.4초 놓쳤다가 다시 보면 사람 안 보임이 되지 않는다", () => {
    const w = ws();
    seen(w, 0, 3000);
    for (let t = 3100; t <= 3400; t += 100) w.applyDetections(frame(t), []);
    seen(w, 3500, 4500);
    for (let t = 3100; t <= 4500; t += 100) expect(w.view(t).person.visible).toBe(true);
  });

  it("빠르게 안 보임이 된 뒤 찍힌 사진의 VLM 답에 사람이 있으면 바로 되돌린다", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    const changes = w.applyScene("v3700", 3700, household(1), new Map(), look, 3700, 5300);
    expect(changes.filter((c) => c.kind === "person_appeared")).toHaveLength(1);
    expect(w.view(5300).person.visible).toBe(true);
  });

  it("VLM 답으로 되돌린 뒤에는 YOLO가 계속 못 봐도 0.5초 만에 다시 안 보임이 되지 않는다(YOLO가 다시 볼 때까지 확정 규칙만)", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    w.applyScene("v3700", 3700, household(1), new Map(), look, 3700, 3800);
    for (let t = 3800; t <= 4800; t += 100) {
      w.applyDetections(frame(t), []);
      expect(w.view(t).person.visible).toBe(true);
      expect(w.view(t).person.vacant).toBeUndefined();
    }
  });

  it("떠난 자리가 화면 밖인 사진(폰이 다른 곳을 봄)의 VLM 답에 사람이 있으면 되돌리지 않는다: 사람이 자리를 옮겼다", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    w.applyScene("v3700", 3700, household(1), new Map(), { ...look, view: AWAY_VIEW }, 3700, 5300);
    expect(w.view(5300).person.visible).toBe(false);
  });

  it("로봇 실행 단계 중에는 VLM 답에 사람이 있어도 되돌리지 않는다(폰을 든 시연자일 수 있다)", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    w.robotActing(true);
    w.applyScene("v3700", 3700, household(1), new Map(), look, 3700, 5300);
    expect(w.view(5300).person.visible).toBe(false);
  });

  it("안 보임이 되기 전에 찍혀 늦게 온 VLM 답이나 사람이 없는 답은 되돌리지 않는다", () => {
    const w = ws();
    seen(w, 0, 3000);
    expect(goneAt(w, 3100, 9000)).toBe(3600);
    w.applyScene("v3500", 3500, household(1), new Map(), look, 3500, 5000);
    expect(w.view(5000).person.visible).toBe(false);
    w.applyScene("v3800", 3800, household(0), new Map(), look, 3800, 5500);
    expect(w.view(5500).person.visible).toBe(false);
  });
});

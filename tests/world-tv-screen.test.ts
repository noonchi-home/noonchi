// TV 화면 속 사람: 사람 상자가 TV 상자 안에 들고(90% 넘게) 그 아래 끝이 TV 아래 끝보다 위면 사람 감지로 세지 않는다(사람 수 · 여럿 보임).
import { describe, expect, it } from "vitest";
import { WorldState } from "../src/world/state/world.js";
import { LOOK_VIEW, engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";

const ws = () => new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [] });
const frame = (t: number) => engineFrame(`e${t}`, t, { view: LOOK_VIEW, jpeg: Buffer.from(String(t)) });
const USER = det("person", 0.9, [150, 20, 120, 330], 0);
const TV = det("tv", 0.9, [300, 30, 150, 100]);
const ON_SCREEN = det("person", 0.8, [330, 40, 50, 80], 0);
/** TV 상자와 95% 겹치지만 아래 끝(135)이 TV 아래 끝(130)보다 아래: TV 앞에 있는 사람이다. */
const IN_FRONT = det("person", 0.9, [310, 35, 80, 100], 0);

describe("TV 화면 속 사람", () => {
  it("TV 상자 안에 든 사람 상자는 세지 않는다: 사용자 한 명만 보인다", () => {
    const w = ws();
    for (let t = 0; t <= 3000; t += 100) w.applyDetections(frame(t), [USER, TV, ON_SCREEN]);
    expect(w.view(3000).person).toMatchObject({ visible: true, count: 1 });
  });
  it("TV 앞에 선 사람(아래 끝이 TV 아래로 나옴)은 센다", () => {
    const w = ws();
    for (let t = 0; t <= 3000; t += 100) w.applyDetections(frame(t), [USER, TV, IN_FRONT]);
    expect(w.view(3000).person).toMatchObject({ visible: true, count: 2 });
  });
  it("TV 화면 속 사람만 있으면 사람이 보이지 않는다", () => {
    const w = ws();
    for (let t = 0; t <= 3000; t += 100) w.applyDetections(frame(t), [TV, ON_SCREEN]);
    expect(w.view(3000).person.visible).toBe(false);
  });
});

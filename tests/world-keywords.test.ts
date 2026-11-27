// 관찰 키워드(대시보드 Vision 칩)와 사람 구역 칸: World State 사람 사실 → 「장소 · 자세 · 물체 · 행동」 네 칸.
import { describe, expect, it } from "vitest";
import { personKeywords } from "../src/world/browser.js";
import type { WorldView } from "../src/contract/world.js";
import { WorldState } from "../src/world/state/world.js";
import { LOOK_VIEW, engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";

const f = (value: string, at: number) => ({ value, at_ms: at, since_ms: at, certainty: "confirmed" as const });
const base = (at: number, over: Partial<WorldView["person"]>, objects: WorldView["objects"] = []): WorldView => ({
  at_ms: at, objects, fixtures: [], devices: [], eye: null, frame_ms: at, vlm_missing: 0, yolo_missing: 0,
  person: { visible: true, since_ms: 0, last_seen_ms: at, count: 1, room: "living", room_label: "거실·복도", position: [9, 4], position_ms: at, near: [], holding: [], facts: {}, answered_ms: at, ...over },
} as WorldView);
const cupInHand = (at: number) => [{ id: "cup_1", cls: "cup", status: "present", facts: { place: f("in_hand", at) } }] as unknown as WorldView["objects"];

describe("관찰 키워드", () => {
  it("식탁 구역 · 앉음 · 든 컵 · 마시는 중 → 장소 식탁, 자세 앉아 있음, 물체 컵, 행동 컵을 들어 마심", () => {
    const w = base(10_000, { zone: { id: "dining_seat", name: "식탁" }, holding: ["cup_1"], facts: { posture: f("sitting", 10_000), activity: f("drinking", 9000) } }, cupInHand(10_000));
    expect(personKeywords(w)).toEqual({ place: "식탁", posture: "앉아 있음", object: "컵", action: "컵을 들어 마심" });
  });
  it("구역이 없으면 방 이름, 10초 넘은 하는 일·든 물건은 뺀다, 사람이 안 보이면 모두 null", () => {
    const w = base(30_000, { zone: null, holding: ["cup_1"], facts: { activity: f("drinking", 10_000) } }, cupInHand(10_000));
    expect(personKeywords(w)).toMatchObject({ place: "거실·복도", object: null, action: null });
    expect(personKeywords(base(1, { visible: false }))).toEqual({ place: null, posture: null, object: null, action: null });
  });
  it("TV 보는 중은 하는 일 글 그대로, 하는 일 모름이면 순간 값(10초 안)을 쓴다", () => {
    expect(personKeywords(base(10_000, { zone: { id: "sofa_watch", name: "소파" }, facts: { activity: f("watching_tv", 9000) } })).action).toBe("TV 보는 중");
    expect(personKeywords(base(10_000, { facts: { activity: f("unknown", 9000), moment: f("picking_up", 9500) } })).action).toBe("물건을 집어 듦");
  });
});

describe("사람 구역 칸", () => {
  const PERSON = det("person", 0.9, [150, 20, 120, 330], 0);
  const frame = (t: number) => engineFrame(`e${t}`, t, { view: LOOK_VIEW, jpeg: Buffer.from(String(t)) });
  const ws = (zoneAt?: (room: string | null, p: [number, number]) => { id: string; name: string } | null) =>
    new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [], ...(zoneAt ? { zoneAt } : {}) });

  it("보이는 사람의 발 자리를 zoneAt에 넘겨 그 구역을 싣고, 안 보이면 null이다", () => {
    const asked: (string | null)[] = [];
    const w = ws((room) => { asked.push(room); return { id: "dining_seat", name: "식탁" }; });
    for (let t = 0; t <= 3000; t += 100) w.applyDetections(frame(t), [PERSON]);
    expect(w.view(3000).person.zone).toEqual({ id: "dining_seat", name: "식탁" });
    expect(asked.at(-1)).toBe("living");
    for (let t = 3100; t <= 9000; t += 100) w.applyDetections(frame(t), []);
    expect(w.view(9000).person.visible).toBe(false);
    expect(w.view(9000).person.zone).toBeNull();
  });
  it("zoneAt이 없으면 칸이 없다(구역 지도 없는 집)", () => {
    const w = ws();
    for (let t = 0; t <= 3000; t += 100) w.applyDetections(frame(t), [PERSON]);
    expect("zone" in w.view(3000).person).toBe(false);
  });
});

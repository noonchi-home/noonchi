// 읽기 층(사실만, 사람이 한 일은 주장하지 않음)과 World 연결: 기획서 온톨로지(관계 일곱·속성 셋) 답 꼴. 낱말장·형식 검사·신호 정의는 tests/scene-ontology.test.ts에 있다.
import { describe, expect, it } from "vitest";
import type { Detection, SceneGraph, SceneObservation } from "../src/contract/observe.js";
import type { PlaneSurface } from "../src/world/place.js";
import { SceneGraphReader, WorldState, type GraphPhoto } from "../src/world/index.js";

type Rel = SceneGraph["relations"][number];
const R = (subject: string, relation: string, object = "none", place = "living_room"): Rel => ({ subject, relation, object, place });
const P = { id: "d1", class: "person", box: [200, 60, 120, 200] as const };
const C = { id: "d2", class: "cup", box: [250, 150, 30, 30] as const };
const at = (ms: number, dets: GraphPhoto["dets"], relations: Rel[], memory = false): GraphPhoto =>
  ({ frameId: "f" + ms, at: ms, width: 480, height: 270, dets, graph: { relations }, memory });
const states = (s: SceneObservation, id: string) => s.observations.filter(o => o.object_id === id).map(o => o.state);
const onTable = R("d2", "placed_on", "dining_table");
const sit = R("d1", "sitting_on", "chair");
/** 앉아 마시고(2초 입에 댐) 식탁 곁에 섰다가 10초에 사람이 빠진다. */
const drinkAndLeave = [
  at(0, [P, C], [sit, onTable]),
  at(2000, [P, C], [sit, R("d1", "holding", "d2"), R("d1", "mouth_on", "d2")]),
  at(4000, [P, C], [sit, onTable]),
  at(6000, [P, C], [R("d1", "standing_at", "dining_table"), onTable]),
  at(8000, [P, C], [R("d1", "standing_at", "dining_table"), onTable]),
  at(10_000, [C], [onTable]),
];
const sipAgain = (t: number) => [
  at(t, [P], [R("d1", "standing_at", "dining_table")]),
  at(t + 2000, [P, C], [sit, R("d1", "holding", "d2"), R("d1", "mouth_on", "d2")]),
];

describe("읽기 층 흐름 규칙", () => {
  it("사람이 한 일(마시는 중·떠남·같은 컵 다시 씀·리모컨 끔)은 주장하지 않고, 관계를 사실로만 낸다(판단 AI가 판단 글로 Trigger를 고른다)", () => {
    const reader = new SceneGraphReader();
    const reads = [...drinkAndLeave, ...sipAgain(20_000)].map(p => reader.read(p));
    for (const r of reads) {
      expect(r.household).toMatchObject({ cup_drinking: null, cup_motion: null, remote_off_tv: null });
      expect(states(r, "d1")).not.toContain("drinking");
    }
    // 사실: 의자에 앉음(자세 관계), 컵에 입을 댐
    expect(states(reads[1]!, "d1")).toEqual(expect.arrayContaining(["sitting", "on_chair", "sitting_on.chair", "holding_object"]));
    expect(states(reads[1]!, "d2")).toEqual(expect.arrayContaining(["in_hand", "mouth_on", "drank"]));
    expect(states(reads.at(-1)!, "d2")).toEqual(expect.arrayContaining(["mouth_on"]));
    const tv = { id: "d3", class: "tv", box: [60, 40, 120, 70] as const };
    const seat = R("d1", "sitting_on", "couch");
    const r = new SceneGraphReader();
    const off = [at(0, [P, tv], [seat, R("d3", "turned_on")]), at(2000, [P, tv], [seat, R("d1", "holding", "remote_1"), R("d3", "turned_on")]),
      at(4000, [P, tv], [seat, R("d1", "holding", "remote_1"), R("d3", "turned_off")])].map(p => r.read(p));
    expect(off.map(x => x.household?.remote_off_tv)).toEqual([null, null, null]);
    expect(states(off[2]!, "d3")).toEqual(["screen_off"]);
    expect(states(off[0]!, "d1")).toEqual(expect.arrayContaining(["sitting_on.sofa"]));
  });

  // 08 식탁 복귀까지 대기(2026-12-02 take-8-tr6fL2, 44.4초 e105 답 그대로): 돌아오는 사람 손의 리모컨을 상자 없는 cup_1로 한 장 답했고, 떠난 컵(d2)은 식탁에 그대로였다
  const e105 = (t: number) => at(t, [{ id: "d1", class: "person", box: [144, 24, 42, 183] as const }, { id: "d2", class: "cup", box: [141, 204, 27, 33] as const },
    { id: "d3", class: "bottle", box: [90, 150, 33, 81] as const }], [R("d1", "holding", "cup_1"), R("d1", "standing_at", "chair"), R("d1", "living_room"),
    R("d2", "placed_on", "dining_table", "kitchen"), R("d2", "contents_unknown", "none", "kitchen"), R("d2", "kitchen", "none", "kitchen"),
    R("d3", "placed_on", "dining_table", "kitchen"), R("d3", "contents_unknown", "none", "kitchen"), R("d3", "kitchen", "none", "kitchen"),
    R("cup_1", "contents_unknown"), R("chair", "living_room"), R("dining_table", "kitchen", "none", "kitchen")]);
  it("든 물건은 손에 있음이고 놓인 자리 사실을 함께 내지 않는다. 감지에 없이 놓인 컵은 사진 전체 상자다", () => {
    const read = new SceneGraphReader().read(at(1, [P], [R("d1", "holding", "cup_1"), R("cup_1", "placed_on", "dining_table")]));
    expect(states(read, "cup_1")).toEqual(["in_hand"]);
    expect(read.objects).toEqual([{ id: "cup_1", cls: "cup", box: { x: 200 / 480, y: 60 / 270, w: 120 / 480, h: 200 / 270 }, det: null }]);
    const resting = new SceneGraphReader().read(at(1, [], [R("cup_1", "placed_on", "desk")]));
    expect(resting.objects).toEqual([{ id: "cup_1", cls: "cup", box: { x: 0, y: 0, w: 1, h: 1 }, det: null }]);
  });
});

describe("싱크대에 넣음", () => {
  const sink = (id: string) => ({ id, class: "sink", box: [120, 160, 220, 90] as const });
  it("싱크대에 서서 컵을 들던 사람이 다음 사진에서 손을 비우고 컵이 싱크대 안이면 그 사람이 넣은 것이다", () => {
    const reader = new SceneGraphReader();
    reader.read(at(47_107, [P, C, sink("d4")], [R("d1", "standing_at", "sink", "kitchen"), R("d1", "holding", "d2", "kitchen")]));
    const placed = reader.read(at(47_573, [P, sink("d4")], [R("d1", "standing_at", "d4", "kitchen"), R("cup_1", "inside", "d4", "kitchen")]));
    expect(placed.household?.cup_handling).toEqual({ cup: "cup_1", by: "d1", action: "place_in_sink" });
    // 싱크대가 아닌 곳에서 들고 있었으면 아니다
    const r2 = new SceneGraphReader();
    r2.read(at(1000, [P, C], [R("d1", "standing_at", "dining_table"), R("d1", "holding", "d2")]));
    expect(r2.read(at(3000, [P], [R("cup_1", "inside", "sink", "kitchen")])).household?.cup_handling ?? null).toBeNull();
  });

  it("넣는 중(들고 있다 + 안에 있다) 다음 사진에서 손이 비면 넣음이고, 그 사진이 컵을 다른 이름으로 적어도 놓은 컵을 싱크대 안으로 낸다", () => {
    const reader = new SceneGraphReader();
    reader.read(at(47_107, [P, C, sink("d4")], [R("d1", "standing_at", "sink", "kitchen"), R("d1", "holding", "d2", "kitchen")]));
    const lowering = reader.read(at(47_573, [P, sink("d4")], [R("d1", "standing_at", "sink", "kitchen"), R("d1", "holding", "cup_1", "kitchen"), R("cup_1", "inside", "sink", "kitchen")]));
    expect(states(lowering, "cup_1")).toEqual(["in_hand"]);
    const placed = reader.read(at(48_507, [P, sink("d6")], [R("d1", "standing_at", "sink", "kitchen"), R("bowl_1", "inside", "sink", "kitchen")]));
    expect(placed.household?.cup_handling).toEqual({ cup: "cup_1", by: "d1", action: "place_in_sink" });
    expect(states(placed, "cup_1")).toEqual(["in_sink"]);
    expect(placed.objects?.map(o => o.id)).toContain("cup_1");
  });

  it("들고 온 사진 없이 싱크대에서 처음 본 쥠은 싱크대 쥠이 아니다", () => {
    const grip = new SceneGraphReader().read(at(3000, [C, sink("d5")], [R("camera_holder", "holding", "d2", "kitchen"), R("d2", "inside", "d5", "kitchen")]));
    expect(grip.household?.held_cup_over_basin ?? null).toBeNull();
  });

  it("싱크대 비전 상태는 물 사실이다: 켜짐 → 물이 흐름, 꺼짐 → 꺼져 있음", () => {
    const read = new SceneGraphReader().read(at(1, [sink("d5")], [R("d5", "turned_on", "none", "kitchen")]));
    expect(states(read, "d5")).toEqual(["water_running"]);
    expect(states(new SceneGraphReader().read(at(1, [sink("d5")], [R("d5", "turned_off", "none", "kitchen")])), "d5")).toEqual(["not_in_use"]);
    expect(states(new SceneGraphReader().read(at(1, [sink("d5")], [R("d5", "vision_unknown", "none", "kitchen")])), "d5")).toEqual([]);
  });
});

describe("World 연결", () => {
  it("World의 「VLM 장면 해석」 줄은 앞 답에 없던 관계만 기획서 낱말로 낸다(자유 글 없음)", () => {
    const w = new WorldState({ evidenceStepMs: 1000, surfaces: () => [], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    const lines = (ms: number, relations: SceneObservation["relations"]) =>
      w.applyScene("f" + ms, ms, { observations: [], relations, scene: "kitchen", summary: "A person drinks." } as SceneObservation, new Map())
        .filter(c => c.kind === "vlm").map(c => c.text);
    const sip = R("person", "mouth_on", "cup");
    expect(lines(1000, [sip, R("cup", "placed_on", "dining_table")])).toEqual(["VLM: 사람 → 컵: 입에 대고 있다 · 컵 → 식탁: 위에 있다"]);
    expect(lines(2000, [sip, R("person", "standing_at", "dining_table")])).toEqual(["VLM: 사람 → 식탁: 서 있다"]);
    expect(lines(3000, [sip, R("person", "standing_at", "dining_table")])).toEqual([]);
    expect(lines(4000, [R("tv", "turned_on")])).toEqual(["VLM: TV 비전 상태: 켜짐"]);
  });

  it("읽기 층이 식탁 컵을 감지 번호로 가리켜도 World는 그 컵을 식탁에 놓인 컵으로 잇는다(물건 id가 아닌 det로)", async () => {
    const { WorldInputs } = await import("../src/world/node.js");
    const table: PlaneSurface = { id: "dining", label: "식탁", kind: "table", dining: true, center: [8, 4] as [number, number], top: .75, radius: 1 };
    const world = new WorldState({ evidenceStepMs: 1000, surfaces: () => [table], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    let now = 0;
    const input = new WorldInputs(world, () => now);
    const reader = new SceneGraphReader();
    const cupDet: Detection = { label: "cup", score: .9, box: [250, 150, 30, 30] as [number, number, number, number], cls: 41, mask: { at: [250, 150, 30, 30] as [number, number, number, number], cols: 0, rows: 0, bits: "" }, foot: [265, 180] as [number, number] };
    for (const t of [1000, 2000, 3000]) {
      now = t;
      const id = "f" + t;
      input.frame({ id, capturedAtMs: t, latestAtMs: t, eye: null, view: null, width: 480, height: 270, verified_source_image: "run" }, [cupDet]);
      input.scene({ kind: "scene", frame_id: id, observed_ms: t, scene: reader.read({ frameId: id, at: t, width: 480, height: 270,
        dets: [{ id: "d1", class: "cup", box: [250, 150, 30, 30] }], graph: { relations: [R("d1", "placed_on", "dining_table")] } }) });
    }
    expect(world.view(3000).objects.find(o => o.cls === "cup")).toMatchObject({ surface: "dining" });
  });

  it("사람이 든 컵을 싱크대에 넣고 다음 사진에서 손을 비우면 World의 그 컵은 주민이 싱크대에 놓은 컵이다", async () => {
    const { WorldInputs } = await import("../src/world/node.js");
    const world = new WorldState({ evidenceStepMs: 1000, surfaces: () => [], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    let now = 0;
    const input = new WorldInputs(world, () => now);
    const reader = new SceneGraphReader();
    const det = (label: string, box: [number, number, number, number]): Detection =>
      ({ label: label as Detection["label"], score: .9, box, cls: 0, mask: { at: box, cols: 0, rows: 0, bits: "" }, foot: [box[0] + box[2] / 2, box[1] + box[3]] });
    const photos: { at: number; dets: [string, [number, number, number, number]][]; relations: Rel[] }[] = [
      { at: 47_107, dets: [["person", [210, 27, 153, 240]], ["cup", [201, 189, 36, 33]], ["oven", [396, 159, 84, 36]], ["sink", [132, 201, 129, 54]]],
        relations: [R("d1", "standing_at", "sink", "kitchen"), R("d1", "holding", "d2", "kitchen")] },
      { at: 47_573, dets: [["person", [201, 18, 156, 249]], ["refrigerator", [0, 0, 138, 267]], ["oven", [396, 147, 84, 36]], ["sink", [189, 177, 78, 57]]],
        relations: [R("d1", "standing_at", "sink", "kitchen"), R("d1", "holding", "cup_1", "kitchen"), R("cup_1", "inside", "sink", "kitchen"), R("d4", "turned_off", "none", "kitchen")] },
      { at: 48_507, dets: [["person", [204, 0, 213, 267]], ["oven", [411, 126, 69, 36]], ["sink", [126, 150, 150, 72]]],
        relations: [R("d1", "standing_at", "sink", "kitchen"), R("bowl_1", "inside", "sink", "kitchen")] },
    ];
    for (const p of photos) {
      now = p.at;
      const id = "f" + p.at;
      input.frame({ id, capturedAtMs: p.at, latestAtMs: p.at, eye: null, view: null, width: 480, height: 270, verified_source_image: "run" }, p.dets.map(([l, b]) => det(l, b)));
      input.scene({ kind: "scene", frame_id: id, observed_ms: p.at, scene: reader.read({ frameId: id, at: p.at, width: 480, height: 270,
        dets: p.dets.map(([l, b], i) => ({ id: "d" + (i + 1), class: l, box: b })), graph: { relations: p.relations } }) });
    }
    expect(world.view(48_507).objects.filter(o => o.cls === "cup").map(o => o.handling)).toContainEqual(expect.objectContaining({ actor: "resident", action: "place_in_sink", at_ms: 48_507 }));
  });
});

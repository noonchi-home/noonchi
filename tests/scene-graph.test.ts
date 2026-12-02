// 읽기 층 흐름 규칙과 World 연결: 기획서 온톨로지(관계 일곱·속성 셋) 답 꼴. 낱말장·형식 검사·신호 정의는 tests/scene-ontology.test.ts에 있다.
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
const claims = (photos: GraphPhoto[]) => { const reader = new SceneGraphReader();
  return photos.map(p => [p.at, reader.read(p).household?.cup_motion?.action ?? null] as const).filter(([, a]) => a); };
const sipAgain = (t: number) => [
  at(t, [P], [R("d1", "standing_at", "dining_table")]),
  at(t + 2000, [P, C], [sit, R("d1", "holding", "d2"), R("d1", "mouth_on", "d2")]),
];

describe("읽기 층 흐름 규칙", () => {
  it("떠남 주장은 마신 사진·곁에 둔 사진·떠나기 전 마지막 모습을 가리킨다", () => {
    const r = new SceneGraphReader();
    const last = drinkAndLeave.map(p => r.read(p)).at(-1)!;
    expect(last.household?.cup_motion).toMatchObject({ action: "leave", cup: "d2", drinking_ms: 2000, before_ms: 6000, motion_ms: 8000 });
  });

  it("떠난 컵을 폰 든 사람이 들고 가면 떠남이 끝나, 뒤에 새로 마셔도 다시 씀이 아니다", () => {
    expect(claims([...drinkAndLeave, at(12_000, [C], [R("camera_holder", "holding", "d2")]), ...sipAgain(58_000)])).toEqual([[10_000, "leave"]]);
  });

  it("떠난 컵이 사람 없는 식탁에서 사라지거나 5분이 지나면 떠남이 끝난다", () => {
    expect(claims([...drinkAndLeave, at(14_000, [], [R("dining_table", "living_room")]), ...sipAgain(58_000)])).toEqual([[10_000, "leave"]]);
    expect(claims([...drinkAndLeave, at(300_000, [C], [onTable]), ...sipAgain(398_000)])).toEqual([[10_000, "leave"]]);
    expect(claims([...drinkAndLeave, ...sipAgain(58_000)])).toEqual([[10_000, "leave"], [60_000, "return_and_drink"]]);
  });

  it("돌아와 병을 드는 동안은 다시 씀이 아니고, 같은 컵을 들거나 입에 대면 다시 씀이다", () => {
    const bottle = { id: "d3", class: "bottle", box: [300, 120, 20, 60] as const };
    const pour = (t: number) => at(t, [P, C, bottle], [sit, R("d1", "holding", "d3"), onTable]);
    const back = at(56_000, [P, C], [R("d1", "standing_at", "dining_table"), onTable]);
    expect(claims([...drinkAndLeave, back, pour(58_000), pour(60_000), ...sipAgain(62_000).slice(1)]))
      .toEqual([[10_000, "leave"], [64_000, "return_and_drink"]]);
    const hold = at(58_000, [P, C], [R("d1", "standing_at", "dining_table"), R("d1", "holding", "d2")]);
    const r = new SceneGraphReader();
    expect([...drinkAndLeave, back, hold].map(p => r.read(p)).at(-1)!.household?.cup_motion).toMatchObject({ action: "return_and_hold", cup: "d2",
      drinking_ms: 2000, left_ms: 10_000, motion_ms: 56_000, pour_ms: null, motion: "person_approaches_and_reaches_for_cup" });
  });

  // 08 식탁 복귀까지 대기(2026-12-02 take-8-tr6fL2, 44.4초 e105 답 그대로): 돌아오는 사람 손의 리모컨을 상자 없는 cup_1로 한 장 답했고, 떠난 컵(d2)은 식탁에 그대로였다
  const e105 = (t: number) => at(t, [{ id: "d1", class: "person", box: [144, 24, 42, 183] as const }, { id: "d2", class: "cup", box: [141, 204, 27, 33] as const },
    { id: "d3", class: "bottle", box: [90, 150, 33, 81] as const }], [R("d1", "holding", "cup_1"), R("d1", "standing_at", "chair"), R("d1", "living_room"),
    R("d2", "placed_on", "dining_table", "kitchen"), R("d2", "contents_unknown", "none", "kitchen"), R("d2", "kitchen", "none", "kitchen"),
    R("d3", "placed_on", "dining_table", "kitchen"), R("d3", "contents_unknown", "none", "kitchen"), R("d3", "kitchen", "none", "kitchen"),
    R("cup_1", "contents_unknown"), R("chair", "living_room"), R("dining_table", "kitchen", "none", "kitchen")]);
  it("마신 뒤 사진에서 손 밖의 컵이 식탁에 남은 그 컵뿐이면, 손에 든 다른 컵은 주장이 가리키는 사진에서만 막는다", () => {
    expect(claims([...drinkAndLeave, e105(56_000), ...sipAgain(58_000)])).toEqual([[10_000, "leave"], [60_000, "return_and_drink"]]);
    // 다가옴은 컵 하나인 사진 중 첫 장이다(e105는 다가옴이 아니다)
    const r = new SceneGraphReader();
    expect([...drinkAndLeave, e105(56_000), ...sipAgain(58_000)].map(p => r.read(p)).at(-1)!.household?.cup_motion).toMatchObject({ motion_ms: 58_000 });
    // 가리키는 사진(다시 씀)에 손 컵과 식탁 컵이 함께 있으면 아니다
    const both = at(60_000, [P, C], [sit, R("d1", "holding", "cup_1"), R("d1", "mouth_on", "cup_1"), onTable]);
    expect(claims([...drinkAndLeave, sipAgain(58_000)[0]!, both])).toEqual([[10_000, "leave"]]);
  });

  it("마신 뒤 식탁 위 다른 컵이나 사람 둘이 보인 사진이 있으면 다시 씀이 아니다", () => {
    const C2 = { id: "d4", class: "cup", box: [320, 150, 30, 30] as const };
    const otherOnTable = at(56_000, [P, C, C2], [R("d1", "standing_at", "chair"), onTable, R("d4", "placed_on", "dining_table")]);
    const P2 = { id: "d5", class: "person", box: [20, 60, 100, 200] as const };
    const two = at(56_000, [P, P2, C], [R("d1", "standing_at", "chair"), R("d5", "standing_at", "dining_table"), onTable]);
    for (const photo of [otherOnTable, two]) expect(claims([...drinkAndLeave, photo, ...sipAgain(58_000)])).toEqual([[10_000, "leave"]]);
  });

  it("마신 컵은 컵 종류만이다: 병에 입을 대면 컵을 함께 들어도 컵 마심이 아니다", () => {
    const bottle = { id: "d3", class: "bottle", box: [300, 120, 20, 60] as const };
    const read = new SceneGraphReader().read(at(1000, [P, C, bottle], [sit, R("d1", "holding", "d2"), R("d1", "holding", "d3"), R("d1", "mouth_on", "d3")]));
    expect(read.household?.cup_drinking ?? null).toBeNull();
  });

  it("사용자가 TV를 끔은 리모컨을 든 사진과 꺼짐 사진이 3.5초 안에 이어질 때다", () => {
    const tv = { id: "d3", class: "tv", box: [60, 40, 120, 70] as const };
    const seat = R("d1", "sitting_on", "couch");
    const run = (gap: number) => { const r = new SceneGraphReader();
      return [at(0, [P, tv], [seat, R("d3", "turned_on")]), at(2000, [P, tv], [seat, R("d1", "holding", "remote_1"), R("d3", "turned_on")]),
        at(2000 + gap, [P, tv], [seat, R("d3", "turned_off")])].map(p => r.read(p).household?.remote_off_tv ?? null).at(-1); };
    expect(run(2000)).toBe("d3");
    expect(run(6000)).toBeNull();
  });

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

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Detection, SceneGraph, SceneObservation } from "../src/contract/observe.js";
import type { PlaneSurface } from "../src/world/place.js";
import { SceneGraphReader, relationText, WorldState, type GraphPhoto } from "../src/world/index.js";
import { GRAPH_STATES } from "../src/world/vocab.js";

// Real gpt-5.5 answers (reasoning none) in the scene-graph form; detected things carry their detection id (work/vlm-ab-1202/fixtures.mts).
type Fixture = { at: number; width: number; height: number; dets: GraphPhoto["dets"]; relations: SceneGraph["relations"] };
const answers = JSON.parse(readFileSync(new URL("./fixtures/scene-graph/b-answers.json", import.meta.url), "utf8")) as Record<"04" | "07" | "02", Fixture[]>;
const photo = (f: Fixture, memory = false): GraphPhoto => ({ frameId: "f" + f.at, at: f.at, width: f.width, height: f.height, dets: f.dets, graph: { relations: f.relations }, memory });
function readTake(take: keyof typeof answers): Map<number, SceneObservation> {
  const reader = new SceneGraphReader();
  return new Map(answers[take].map(f => [f.at, reader.read(photo(f))]));
}
const states = (s: SceneObservation, id: string) => s.observations.filter(o => o.object_id === id).map(o => o.state);

describe("읽기 층: 실제 B 답 → World State 사실", () => {
  it("마시는 중은 최근 3장 안의 앉음과 같은 컵 듦·입에 댐으로 정하고, 그때 든 컵이 마신 컵이다", () => {
    const read = readTake("04");
    const drinking = [...read].filter(([, s]) => states(s, "d1").includes("drinking")).map(([at]) => at);
    expect(drinking).toEqual([29972, 30005, 31205, 33205, 33605]);
    expect(read.get(29972)!.household?.cup_drinking).toEqual({ cup: "d2", by: "d1" });
    // The cup in hand at 33.2 s has no detection: it keeps the model's own name.
    expect(read.get(33205)!.household?.cup_drinking).toEqual({ cup: "cup_1", by: "d1" });
    expect(read.get(33672)!.household?.cup_drinking ?? null).toBeNull();
    expect(read.get(28003)!.household?.cup_drinking ?? null).toBeNull();
  });

  it("앉음이 최근 3장 안에 없으면 입에 대도 마시는 중이 아니다", () => {
    const reader = new SceneGraphReader();
    const standing = answers["04"].map(f => ({ ...f, relations: f.relations.map(r => r.relation === "sitting_on" ? { ...r, relation: "standing_at" } : r) }));
    const read = new Map(standing.map(f => [f.at, reader.read(photo(f))]));
    expect(states(read.get(29972)!, "d1")).not.toContain("drinking");
    expect(read.get(29972)!.household?.cup_drinking ?? null).toBeNull();
  });

  it("사람이 하는 일 낱말(먹는 중 등)은 그대로 하는 일이고, 마시는 중은 규칙만 정한다", () => {
    const at = (relations: Fixture["relations"]) => new SceneGraphReader().read(photo({ at: 1000, width: 480, height: 270,
      dets: [{ id: "d1", class: "person", box: [200, 60, 120, 200] }], relations }));
    expect(states(at([{ subject: "d1", relation: "sitting_on", object: "chair", place: "dining_table" },
      { subject: "d1", relation: "eating", object: "none", place: "dining_table" }]), "d1")).toEqual(["sitting", "on_chair", "eating"]);
    expect(GRAPH_STATES).not.toContain("drinking");
  });

  it("든 물건은 place가 식탁·none으로 흔들려도 손에 있음이다", () => {
    const read = readTake("04");
    for (const at of [29972, 33605]) {
      expect(states(read.get(at)!, "d2"), String(at)).toContain("in_hand");
      expect(states(read.get(at)!, "d2"), String(at)).not.toContain("on_table");
    }
    expect(states(read.get(34772)!, "d2")).toEqual(["on_table"]);
    expect(read.get(34772)!.household?.cup_on_dining_table).toBe("d2");
    const held = read.get(33205)!.objects?.find(o => o.id === "cup_1");
    expect(held).toMatchObject({ cls: "cup", det: null });
    // A cup the model saw but YOLO missed, resting somewhere: a whole-photo box (position unknown).
    const resting = new SceneGraphReader().read(photo({ at: 1, width: 480, height: 270, dets: [], relations: [{ subject: "cup_1", relation: "placed_on", object: "desk", place: "desk" }] }));
    expect(resting.objects).toEqual([{ id: "cup_1", cls: "cup", box: { x: 0, y: 0, w: 1, h: 1 }, det: null }]);
  });

  it("마신 뒤 식탁에 컵을 두고 걸어 나가면 사람이 빠진 사진에 떠남 주장이 한 번 나온다", () => {
    const read = readTake("04");
    const claims = [...read].filter(([, s]) => s.household?.cup_motion).map(([at, s]) => [at, s.household!.cup_motion]);
    expect(claims).toEqual([[40773, { action: "leave", cup: "d1", drinking_ms: 33605, left_ms: null, before_ms: 36772, motion_ms: 38772, pour_ms: null,
      identity: "same_person_and_cup", alternatives: "none_visible", motion: "person_moves_away_without_cup" }]]);
  });

  it("떠난 사람이 돌아와 식탁에 남은 컵에 따르는 동안 따름 관계를 낸다", () => {
    const read = readTake("07");
    expect(read.get(61175)!.household?.cup_pouring).toEqual({ cup: "d2", by: "d1" });
    expect(read.get(64510)!.household?.cup_pouring ?? null).toBeNull();
  });

  it("TV 화면과 TV를 보는 사람: 화면 사실, 앉음·소파, 보는 중, TV 쪽 시선", () => {
    const read = readTake("02");
    const on = read.get(17035)!;
    expect(states(on, "d2")).toEqual(["screen_on"]);
    expect(states(on, "d1")).toEqual(expect.arrayContaining(["sitting", "on_sofa", "watching_tv"]));
    expect(on.household?.people).toEqual([{ id: "d1", attention: "toward_tv" }]);
    expect(states(read.get(16768)!, "d2")).toEqual(["screen_off"]);
  });

  it("치운 컵 기억이 있을 때만 식탁에 돌아와 컵 없는 식탁을 본 사람이 cup_missing_on_return이다", () => {
    const base: Fixture = { at: 90_000, width: 480, height: 270, dets: [{ id: "d1", class: "person", box: [200, 60, 120, 200] }], relations: [
      { subject: "d1", relation: "standing_at", object: "dining_table", place: "dining_table" },
      { subject: "d1", relation: "looking_at", object: "dining_table", place: "dining_table" },
      { subject: "dining_table", relation: "fully_visible", object: "none", place: "dining_table" }] };
    expect(new SceneGraphReader().read(photo(base, true)).household?.cup_missing_on_return).toBe("d1");
    expect(new SceneGraphReader().read(photo(base, false)).household?.cup_missing_on_return ?? null).toBeNull();
    const cup: Fixture = { ...base, dets: [...base.dets, { id: "d2", class: "cup", box: [250, 150, 30, 30] }],
      relations: [...base.relations, { subject: "d2", relation: "placed_on", object: "dining_table", place: "dining_table" }] };
    expect(new SceneGraphReader().read(photo(cup, true)).household?.cup_missing_on_return ?? null).toBeNull();
  });

  it("폰을 든 사람이 컵을 들고 와 싱크대 위에서 내려 넣으면 쥠, 다음 사진에서 손을 떼면 싱크대에 놓음이다", () => {
    const reader = new SceneGraphReader();
    const cup = { id: "d1", class: "cup", box: [200, 150, 40, 50] as const };
    const sink = { id: "d2", class: "sink", box: [120, 160, 220, 90] as const };
    const carry = reader.read(photo({ at: 1000, width: 480, height: 270, dets: [cup], relations: [
      { subject: "camera_holder", relation: "holding", object: "d1", place: "kitchen" }] }));
    expect(carry.household?.cup_handling).toEqual({ cup: "d1", by: "camera_holder", action: "carry" });
    const grip = reader.read(photo({ at: 3000, width: 480, height: 270, dets: [cup, sink], relations: [
      { subject: "camera_holder", relation: "lowering_into", object: "d1", place: "sink" }] }));
    expect(grip.household?.held_cup_over_basin).toEqual({ cup: "d1", sink: "d2", carry_ms: 1000, identity: "same_camera_holder_and_cup",
      contact: "gripped_at_open_kitchen_basin_rim" });
    expect(states(grip, "d1")).toContain("in_hand");
    const released = reader.read(photo({ at: 5000, width: 480, height: 270, dets: [sink], relations: [
      { subject: "d2", relation: "fully_visible", object: "none", place: "kitchen" }] }));
    expect(released.household?.cup_handling).toEqual({ cup: "d1", by: "camera_holder", action: "place_in_sink" });
  });

  it("싱크대 앞에서 컵을 들던 사람이 다음 사진에서 손을 비우고 컵이 싱크대 안이면 그 사람이 싱크대에 놓은 것이다(실제 03 47.1→47.6초 답 꼴)", () => {
    const reader = new SceneGraphReader();
    const person = { id: "d1", class: "person", box: [200, 40, 120, 220] as const };
    reader.read(photo({ at: 47_107, width: 480, height: 270, dets: [person, { id: "d2", class: "cup", box: [260, 150, 30, 30] }, { id: "d4", class: "sink", box: [120, 160, 220, 90] }],
      relations: [{ subject: "d1", relation: "standing_at", object: "sink", place: "kitchen" }, { subject: "d1", relation: "holding", object: "d2", place: "hand" }] }));
    const placed = reader.read(photo({ at: 47_573, width: 480, height: 270, dets: [person, { id: "d4", class: "sink", box: [120, 160, 220, 90] }],
      relations: [{ subject: "d1", relation: "standing_at", object: "d4", place: "kitchen" }, { subject: "cup_1", relation: "inside", object: "d4", place: "sink" }] }));
    expect(placed.household?.cup_handling).toEqual({ cup: "cup_1", by: "d1", action: "place_in_sink" });
    // 싱크대가 아닌 곳에서 들고 있었으면 아니다
    const r2 = new SceneGraphReader();
    r2.read(photo({ at: 1000, width: 480, height: 270, dets: [person, { id: "d2", class: "cup", box: [260, 150, 30, 30] }],
      relations: [{ subject: "d1", relation: "standing_at", object: "dining_table", place: "dining_table" }, { subject: "d1", relation: "holding", object: "d2", place: "hand" }] }));
    expect(r2.read(photo({ at: 3000, width: 480, height: 270, dets: [person], relations: [{ subject: "cup_1", relation: "inside", object: "sink", place: "sink" }] }))
      .household?.cup_handling ?? null).toBeNull();
  });

  it("손에 든 컵이 같은 사진에서 싱크대 안이면 싱크대에 내려 넣는 중이다(실제 04 82.78초 답 꼴)", () => {
    const reader = new SceneGraphReader();
    const cup = { id: "d2", class: "cup", box: [200, 150, 40, 50] as const };
    const sink = { id: "d3", class: "sink", box: [120, 160, 220, 90] as const };
    reader.read(photo({ at: 1000, width: 480, height: 270, dets: [cup], relations: [{ subject: "camera_holder", relation: "holding", object: "d2", place: "hand" }] }));
    const grip = reader.read(photo({ at: 3000, width: 480, height: 270, dets: [cup, sink],
      relations: [{ subject: "camera_holder", relation: "holding", object: "d2", place: "hand" }, { subject: "d2", relation: "inside", object: "d3", place: "sink" }] }));
    expect(grip.household?.held_cup_over_basin).toMatchObject({ cup: "d2", sink: "d3", carry_ms: 1000 });
    expect(states(grip, "d2")).toEqual(expect.arrayContaining(["in_hand"]));
    expect(states(grip, "d2")).not.toContain("in_sink");
  });

  it("들고 온 사진 없이 싱크대에서 처음 본 쥠은 싱크대 쥠이 아니다", () => {
    const reader = new SceneGraphReader();
    const grip = reader.read(photo({ at: 3000, width: 480, height: 270, dets: [{ id: "d1", class: "cup", box: [200, 150, 40, 50] }, { id: "d2", class: "sink", box: [120, 160, 220, 90] }],
      relations: [{ subject: "camera_holder", relation: "lowering_into", object: "d1", place: "sink" }] }));
    expect(grip.household?.held_cup_over_basin ?? null).toBeNull();
  });
});

describe("읽기 층 흐름 규칙(worker2 검토 12-02)", () => {
  type Rel = SceneGraph["relations"][number];
  const R = (subject: string, relation: string, object = "none", place = "unknown"): Rel => ({ subject, relation, object, place });
  const P = { id: "d1", class: "person", box: [200, 60, 120, 200] as const };
  const C = { id: "d2", class: "cup", box: [250, 150, 30, 30] as const };
  const at = (ms: number, dets: GraphPhoto["dets"], relations: Rel[], memory = false): GraphPhoto =>
    ({ frameId: "f" + ms, at: ms, width: 480, height: 270, dets, graph: { relations }, memory });
  const onTable = R("d2", "placed_on", "dining_table", "dining_table");
  /** 앉아 마시고(2초 입에 댐) 식탁 옆에 섰다가 걸어 나가 10초에 사람이 빠진다(04 B 답 꼴). */
  const drinkAndLeave = [
    at(0, [P, C], [R("d1", "sitting_on", "chair", "dining_table"), onTable]),
    at(2000, [P, C], [R("d1", "sitting_on", "chair", "dining_table"), R("d1", "holding", "d2", "hand"), R("d1", "mouth_on", "d2", "dining_table")]),
    at(4000, [P, C], [R("d1", "sitting_on", "chair", "dining_table"), onTable]),
    at(6000, [P, C], [R("d1", "standing_at", "dining_table", "dining_table"), onTable]),
    at(8000, [P, C], [R("d1", "walking_away_from", "dining_table", "floor"), onTable]),
    at(10_000, [C], [onTable]),
  ];
  const claims = (photos: GraphPhoto[]) => { const reader = new SceneGraphReader();
    return photos.map(p => [p.at, reader.read(p).household?.cup_motion?.action ?? null] as const).filter(([, a]) => a); };
  const sipAgain = (t: number) => [
    at(t, [P], [R("d1", "walking_toward", "dining_table", "floor")]),
    at(t + 2000, [P, C], [R("d1", "sitting_on", "chair", "dining_table"), R("d1", "holding", "d2", "hand"), R("d1", "mouth_on", "d2", "dining_table")]),
  ];

  it("떠난 컵을 폰 든 사람이 들고 가면 떠남이 끝나, 뒤에 새로 마셔도 돌아옴이 아니다", () => {
    expect(claims([...drinkAndLeave, at(12_000, [C], [R("camera_holder", "holding", "d2", "hand")]), ...sipAgain(58_000)])).toEqual([[10_000, "leave"]]);
  });

  it("떠난 컵이 사람 없는 다 보이는 식탁에서 사라지거나 5분이 지나면 떠남이 끝난다", () => {
    expect(claims([...drinkAndLeave, at(14_000, [], [R("dining_table", "fully_visible", "none", "dining_table")]), ...sipAgain(58_000)])).toEqual([[10_000, "leave"]]);
    // 컵이 사람 없이 식탁에 남아 있어도 떠난 지 5분이 넘으면 돌아옴이 아니다
    expect(claims([...drinkAndLeave, at(300_000, [C], [onTable]), ...sipAgain(398_000)])).toEqual([[10_000, "leave"]]);
    expect(claims([...drinkAndLeave, ...sipAgain(58_000)])).toEqual([[10_000, "leave"], [60_000, "return_and_drink"]]);
  });

  it("따름 끝은 따름 없는 사진이 두 장 이어질 때이고, 돌아와 같은 자리 컵을 들기만 해도 같은 컵이다", () => {
    const bottle = { id: "d3", class: "bottle", box: [300, 120, 20, 60] as const };
    const pour = (t: number) => at(t, [P, C, bottle], [R("d1", "sitting_on", "chair", "dining_table"), R("d1", "holding", "d3", "hand"), R("d3", "pouring_into", "d2", "dining_table"), onTable]);
    const still = (t: number) => at(t, [P, C, bottle], [R("d1", "sitting_on", "chair", "dining_table"), onTable]);
    const back = [at(56_000, [P, C], [R("d1", "walking_toward", "dining_table", "floor"), onTable])];
    expect(claims([...drinkAndLeave, ...back, pour(58_000), still(60_000), pour(62_000), still(64_000), still(66_000)]))
      .toEqual([[10_000, "leave"], [66_000, "return_and_pour"]]);
    const hold = at(58_000, [P, C], [R("d1", "standing_at", "dining_table", "dining_table"), R("d1", "holding", "d2", "hand")]);
    const r = new SceneGraphReader();
    const last = [...drinkAndLeave, ...back, hold].map(p => r.read(p)).at(-1)!;
    expect(last.household?.cup_motion).toMatchObject({ action: "return_and_hold", cup: "d2", drinking_ms: 2000, left_ms: 10_000, motion_ms: 56_000,
      pour_ms: null, motion: "person_approaches_and_reaches_for_cup" });
  });

  it("실제 07: 따르다 한 장 빈 사진(64.51초)에서는 돌아옴을 내지 않고, 68.41초 다시 마심이 같은 컵 다시 씀이다", () => {
    const read = readTake("07");
    expect([...read].filter(([, s]) => s.household?.cup_motion).map(([t, s]) => [t, s.household!.cup_motion!.action]))
      .toEqual([[34205, "leave"], [68410, "return_and_drink"]]);
  });

  it("마신 컵은 컵 종류만이다: 병에 입을 대면 컵을 함께 들어도 컵 마심이 아니다", () => {
    const bottle = { id: "d3", class: "bottle", box: [300, 120, 20, 60] as const };
    const read = new SceneGraphReader().read(at(1000, [P, C, bottle], [R("d1", "sitting_on", "chair", "dining_table"),
      R("d1", "holding", "d2", "hand"), R("d1", "holding", "d3", "hand"), R("d1", "mouth_on", "d3", "dining_table")]));
    expect(read.household?.cup_drinking ?? null).toBeNull();
  });

  it("리모컨 끔은 리모컨을 향한 사진과 화면이 꺼진 사진이 3초 안에 이어져도 받는다", () => {
    const tv = { id: "d2", class: "tv", box: [60, 40, 120, 70] as const };
    const look = R("d1", "looking_at", "d2", "couch");
    const run = (gap: number) => { const r = new SceneGraphReader();
      return [at(0, [P, tv], [look, R("d2", "screen_on")]), at(2000, [P, tv], [look, R("d1", "pointing_remote_at", "d2", "couch"), R("d2", "screen_on")]),
        at(2000 + gap, [P, tv], [look, R("d2", "screen_off")])].map(p => r.read(p).household?.remote_off_tv ?? null).at(-1); };
    expect(run(2000)).toBe("d2");
    expect(run(6000)).toBeNull();
  });

  it("켜진 TV를 보며 앉아 있으면 모델이 쉬는 중이라 해도 TV 보는 중이다(실제 02 25.2초 답 꼴)", () => {
    const tv = { id: "d2", class: "tv", box: [60, 40, 120, 70] as const };
    const read = new SceneGraphReader().read(at(25_203, [P, tv], [R("d1", "sitting_on", "couch", "living_room"), R("d1", "looking_at", "d2", "living_room"),
      R("d1", "resting", "none", "couch"), R("d2", "placed_on", "tv_stand", "living_room"), R("d2", "screen_on", "none", "living_room")]));
    expect(states(read, "d1")).toEqual(["sitting", "on_sofa", "watching_tv"]);
    const eating = new SceneGraphReader().read(at(25_203, [P], [R("d1", "sitting_on", "chair", "dining_table"), R("d1", "eating", "none", "dining_table")]));
    expect(states(eating, "d1")).toContain("eating");
  });

  it("꺼진 TV를 보는 것은 TV 보는 중이 아니다(실제 02 16.77초)", () => {
    const read = readTake("02");
    expect(states(read.get(16768)!, "d1")).not.toContain("watching_tv");
    expect(states(read.get(17035)!, "d1")).toContain("watching_tv");
  });
});

describe("Agent Trace 글", () => {
  it("관계는 낱말장 한국어 이름으로 적는다", () => {
    expect(relationText({ subject: "person", relation: "mouth_on", object: "cup", place: "dining_table" })).toBe("사람 → 컵: 입에 댐");
    expect(relationText({ subject: "tv", relation: "screen_on", object: "none", place: "tv_stand" })).toBe("TV: 화면 켜짐");
    expect(relationText({ subject: "camera_holder", relation: "lowering_into", object: "cup", place: "sink" })).toBe("폰을 든 사람 → 컵: 내려 넣는 중");
    const read = readTake("04").get(29972)!;
    expect(read.relations).toContainEqual({ subject: "person", relation: "mouth_on", object: "cup", place: "dining_table" });
  });

  it("World의 「VLM 장면 해석」 줄은 앞 답에 없던 관계만 낱말장 이름으로 낸다(자유 글 없음)", () => {
    const w = new WorldState({ evidenceStepMs: 1000, surfaces: () => [], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    const lines = (at: number, relations: SceneObservation["relations"]) =>
      w.applyScene("f" + at, at, { observations: [], relations, scene: "kitchen", summary: "A person drinks." } as SceneObservation, new Map())
        .filter(c => c.kind === "vlm").map(c => c.text);
    const sip = { subject: "person", relation: "mouth_on", object: "cup", place: "dining_table" };
    expect(lines(1000, [sip, { subject: "cup", relation: "placed_on", object: "dining_table", place: "dining_table" }]))
      .toEqual(["VLM: 사람 → 컵: 입에 댐 · 컵 → 식탁: 놓여 있음"]);
    expect(lines(2000, [sip, { subject: "person", relation: "standing_at", object: "dining_table", place: "dining_table" }])).toEqual(["VLM: 사람 → 식탁: 서 있음"]);
    expect(lines(3000, [sip, { subject: "person", relation: "standing_at", object: "dining_table", place: "dining_table" }])).toEqual([]);
  });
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
      dets: [{ id: "d1", class: "cup", box: [250, 150, 30, 30] }], graph: { relations: [{ subject: "d1", relation: "placed_on", object: "dining_table", place: "dining_table" }] } }) });
  }
  expect(world.view(3000).objects.find(o => o.cls === "cup")).toMatchObject({ surface: "dining" });
});

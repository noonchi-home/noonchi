// 장면 그래프 낱말장 = 기획서 온톨로지(PPT #14·#16, 기획서 3.2·4절, 사용자 결정 2026-12-02 「지금맞추고」).
// 클래스 셋(사람·물건·가구가전), 속성 셋(장소·내용물·비전 상태), 관계 일곱과 그 주어 → 대상 조합만 둔다. 목록 밖 묶음은 형식 검사가 버린다.
import { describe, expect, it } from "vitest";
import type { SceneGraph, SceneObservation } from "../src/contract/observe.js";
import { graphSchema, parseGraph, SCENE_PROMPT } from "../src/observe/scene.js";
import { SceneGraphReader, relationText, type GraphPhoto } from "../src/world/index.js";
import { ATTRIBUTE_VALUES, ATTRIBUTES, FURNITURE, graphGroupOf, ontologyAllows, RELATIONS, ROOMS } from "../src/world/vocab.js";

type Rel = SceneGraph["relations"][number];
const R = (subject: string, relation: string, object = "none", place = "living_room"): Rel => ({ subject, relation, object, place });
const P = { id: "d1", class: "person", box: [200, 60, 120, 200] as const };
const C = { id: "d2", class: "cup", box: [250, 150, 30, 30] as const };
const TV = { id: "d3", class: "tv", box: [60, 40, 120, 70] as const };
const REMOTE = { id: "d4", class: "remote", box: [240, 170, 20, 10] as const };
const SINK = { id: "d5", class: "sink", box: [120, 160, 220, 90] as const };
const at = (ms: number, dets: GraphPhoto["dets"], relations: Rel[], memory = false): GraphPhoto =>
  ({ frameId: "f" + ms, at: ms, width: 480, height: 270, dets, graph: { relations }, memory });
const states = (s: SceneObservation, id: string) => s.observations.filter(o => o.object_id === id).map(o => o.state);
const run = (photos: GraphPhoto[]) => { const r = new SceneGraphReader(); return photos.map(p => r.read(p)); };

describe("낱말장 = 기획서 온톨로지", () => {
  it("관계는 일곱이고 이름과 주어 → 대상 조합이 기획서 그대로다", () => {
    expect(Object.fromEntries(Object.entries(RELATIONS).map(([k, v]) => [k, [v.label, v.from, v.to]]))).toEqual({
      holding: ["들고 있다", "person", "object"], mouth_on: ["입에 대고 있다", "person", "object"],
      placed_on: ["위에 있다", "object", "furniture"], inside: ["안에 있다", "object", "furniture"],
      sitting_on: ["앉아 있다", "person", "furniture"], lying_on: ["누워 있다", "person", "furniture"], standing_at: ["서 있다", "person", "furniture"],
    });
  });

  it("속성은 장소(사람·물건·가구가전), 내용물(물건), 비전 상태(가구가전)뿐이고 값도 기획서 낱말이다", () => {
    expect(Object.fromEntries(Object.entries(ATTRIBUTES).map(([k, v]) => [k, [v.label, [...v.for]]]))).toEqual({
      place: ["장소", ["person", "object", "furniture"]], contents: ["내용물", ["object"]], vision: ["비전 상태", ["furniture"]],
    });
    const values = (a: string) => Object.entries(ATTRIBUTE_VALUES).filter(([, v]) => v.attribute === a).map(([, v]) => v.label);
    expect(values("contents")).toEqual(["비어 있음", "있음", "안 보임"]);
    expect(values("vision")).toEqual(["켜짐", "꺼짐", "안 보임"]);
    expect(values("place")).toEqual([...Object.entries(ROOMS).filter(([k]) => k !== "unknown").map(([, v]) => v.label), "안 보임"]);
    // 빼는 속성·관계는 낱말장 어디에도 없다
    const words = JSON.stringify([RELATIONS, ATTRIBUTES, ATTRIBUTE_VALUES, ROOMS, FURNITURE, graphSchema([])]);
    for (const gone of ["opaque", "see_through", "\"open\"", "\"closed\"", "in_use", "water_running", "eating", "resting", "walking_toward",
      "walking_away_from", "pouring_into", "looking_at", "pointing_remote_at", "lowering_into", "fully_visible", "\"hand\""]) expect(words, gone).not.toContain(gone);
  });

  it("클래스: 사람(폰을 든 사람 포함), 물건, 가구·가전", () => {
    expect(["person", "camera_holder", "cup", "bottle", "bowl", "book", "remote", "tv", "sink", "chair", "couch", "bed", "dining_table", "floor"].map(graphGroupOf))
      .toEqual(["person", "person", "object", "object", "object", "object", "object", "furniture", "furniture", "furniture", "furniture", "furniture", "furniture", "furniture"]);
    expect(ontologyAllows("person", "holding", "object")).toBe(true);
    expect(ontologyAllows("object", "holding", "person")).toBe(false);
    expect(ontologyAllows("person", "placed_on", "furniture")).toBe(false);
    expect(ontologyAllows("object", "empty", "none")).toBe(true);
    expect(ontologyAllows("furniture", "empty", "none")).toBe(false);
    expect(ontologyAllows("furniture", "turned_on", "none")).toBe(true);
    expect(ontologyAllows("object", "turned_on", "none")).toBe(false);
    expect(ontologyAllows("person", "kitchen", "none")).toBe(true);
    expect(ontologyAllows("person", "holding", "none")).toBe(false);
  });

  it("장소 칸은 방이고, 질문은 일곱 관계와 속성 값만 싣는다", () => {
    const schema = graphSchema([{ id: "d1" }]) as { properties: { relations: { items: { properties: Record<string, { enum: string[] }> } } } };
    const item = schema.properties.relations.items.properties;
    expect(item.place!.enum).toEqual(Object.keys(ROOMS));
    expect(item.relation!.enum).toEqual([...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES)]);
    for (const k of [...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES)]) expect(SCENE_PROMPT, k).toMatch(new RegExp(`\\b${k}\\b`));
    expect(SCENE_PROMPT).toMatch(/only what is visible/i);
  });

  it("형식 검사: 낱말장 밖 조합과 대상이 맞지 않는 속성은 버리고, 맞는 묶음만 남긴다", () => {
    const dets = [P, C, TV];
    const ok = [R("d1", "holding", "d2"), R("d2", "placed_on", "dining_table"), R("d2", "empty"), R("d3", "turned_off"), R("d1", "sitting_on", "couch"), R("d1", "living_room")];
    const bad = [R("d2", "holding", "d1"), R("d1", "placed_on", "dining_table"), R("d3", "empty"), R("d2", "turned_on"), R("d1", "holding", "none"),
      R("d1", "sitting_on", "d2"), R("couch", "inside", "d3"), R("d2", "mouth_on", "d1")];
    expect(parseGraph(JSON.stringify({ relations: [...ok, ...bad] }), dets)).toEqual({ relations: ok });
    // 칸·낱말 자체가 틀린 답은 다시 묻는다
    expect(() => parseGraph(JSON.stringify({ relations: [R("d1", "looking_at", "d3")] }), dets)).toThrow();
    expect(() => parseGraph(JSON.stringify({ relations: [R("d1", "holding", "d2", "hand")] }), dets)).toThrow();
  });

  it("Agent Trace 글은 기획서 낱말이다: 관계는 「주어 → 대상: 관계」, 속성은 「주어 속성: 값」", () => {
    expect(relationText(R("person", "mouth_on", "cup"))).toBe("사람 → 컵: 입에 대고 있다");
    expect(relationText(R("cup", "placed_on", "dining_table"))).toBe("컵 → 식탁: 위에 있다");
    expect(relationText(R("tv", "turned_on"))).toBe("TV 비전 상태: 켜짐");
    expect(relationText(R("cup", "has_contents"))).toBe("컵 내용물: 있음");
    expect(relationText(R("person", "kitchen"))).toBe("사람 장소: 주방");
    expect(relationText(R("camera_holder", "standing_at", "sink"))).toBe("폰을 든 사람 → 싱크대: 서 있다");
  });
});

describe("신호를 일곱 관계와 속성으로 정한다", () => {
  const onTable = R("d2", "placed_on", "dining_table");
  const sit = R("d1", "sitting_on", "chair");
  const sip = [R("d1", "holding", "d2"), R("d1", "mouth_on", "d2")];
  /** 앉아 마시고, 앉은 채 컵을 내려놓고, 일어서고, 사람이 빠진다. */
  const drinkAndLeave = [
    at(0, [P, C], [sit, onTable]),
    at(2000, [P, C], [sit, ...sip]),
    at(4000, [P, C], [sit, onTable]),
    at(6000, [P, C], [R("d1", "standing_at", "dining_table"), onTable]),
    at(8000, [C], [onTable]),
  ];

  it("마시기 시작: 사람 → 의자 앉아 있다 + 사람 → 컵 입에 대고 있다(최근 3장 안)", () => {
    const read = run(drinkAndLeave);
    expect(read[1]!.household?.cup_drinking).toEqual({ cup: "d2", by: "d1" });
    expect(states(read[1]!, "d1")).toEqual(expect.arrayContaining(["sitting", "on_chair", "drinking", "holding_object"]));
    // 서서 입에 대면 마시기 시작이 아니다
    const standing = run([at(0, [P, C], [R("d1", "standing_at", "dining_table"), ...sip])]);
    expect(standing[0]!.household?.cup_drinking ?? null).toBeNull();
    // 입에 대지 않고 들기만 하면 아니다
    expect(run([at(0, [P, C], [sit, R("d1", "holding", "d2")])])[0]!.household?.cup_drinking ?? null).toBeNull();
  });

  it("먹는 중: 마시기와 같은 원리로 사람 → 의자 앉아 있다 + 사람 → 음식·그릇 입에 대고 있다(최근 3장 안)", () => {
    const B = { id: "d3", class: "bowl", box: [260, 160, 40, 20] as const };
    const read = run([at(0, [P, B], [sit, R("d1", "mouth_on", "d3")]), at(2000, [P, B], [sit, R("d3", "placed_on", "dining_table")])]);
    expect(read.map(s => states(s, "d1"))).toEqual([expect.arrayContaining(["eating"]), expect.arrayContaining(["eating"])]);
    expect(read[0]!.household?.cup_drinking ?? null).toBeNull();
    // 서서 입에 대거나, 컵을 입에 대면 먹는 중이 아니다
    expect(states(run([at(0, [P, B], [R("d1", "standing_at", "counter", "kitchen"), R("d1", "mouth_on", "d3")])])[0]!, "d1")).not.toContain("eating");
    expect(states(run([at(0, [P, C], [sit, R("d1", "mouth_on", "d2")])])[0]!, "d1")).not.toContain("eating");
  });

  it("떠남: 앉아 마신 사람이 일어선 뒤 사라지고 식탁에 컵이 남으면 한 번", () => {
    const claims = run(drinkAndLeave).map((s, i) => [drinkAndLeave[i]!.at, s.household?.cup_motion] as const).filter(([, c]) => c);
    expect(claims).toEqual([[8000, { action: "leave", cup: "d2", drinking_ms: 2000, left_ms: null, before_ms: 4000, motion_ms: 6000, pour_ms: null,
      identity: "same_person_and_cup", alternatives: "none_visible", motion: "person_moves_away_without_cup" }]]);
    // 사람이 안 보임(장소 속성)이라고 답해도 떠남이다
    const said = [...drinkAndLeave.slice(0, 4), at(8000, [C], [onTable, R("person_1", "not_visible", "none", "unknown")])];
    expect(run(said).at(-1)!.household?.cup_motion?.action).toBe("leave");
    // 다른 방에 서 있으면 떠남이다
    const away = [...drinkAndLeave.slice(0, 4), at(8000, [P, C], [onTable, R("d1", "standing_at", "counter", "kitchen")])];
    expect(run(away).at(-1)!.household?.cup_motion?.action).toBe("leave");
    // 앉아 있는 동안은 떠남이 아니다
    const seated = [...drinkAndLeave.slice(0, 3), at(6000, [P, C], [sit, onTable]), at(8000, [P, C], [sit, onTable])];
    expect(run(seated).some(s => s.household?.cup_motion)).toBe(false);
    // 식탁 곁(의자에 앉음·식탁에 섬)에 있는 동안은 VLM이 방 이름을 다르게 답해도 떠남이 아니다(실제 05: 마신 사진 kitchen, 26.4초 같은 자리 living_room)
    const relabeled = [...drinkAndLeave.slice(0, 3).map(p => ({ ...p, graph: { relations: p.graph.relations.map(r => ({ ...r, place: "kitchen" })) } })),
      at(6000, [P, C], [R("d1", "sitting_on", "chair"), R("d1", "standing_at", "dining_table"), onTable]),
      at(8000, [P, C], [R("d1", "standing_at", "chair"), onTable])];
    expect(run(relabeled).some(s => s.household?.cup_motion)).toBe(false);
    // 그 뒤 식탁 곁을 떠나 안 보이면 그때 떠남이다
    expect(run([...relabeled, at(10_000, [C], [onTable])]).at(-1)!.household?.cup_motion?.action).toBe("leave");
  });

  it("같은 컵 다시 씀: 떠난 사람이 돌아와 식탁에 남은 컵을 들고 있다·입에 대고 있다", () => {
    const back = (t: number) => at(t, [P, C], [R("d1", "standing_at", "dining_table"), onTable]);
    const hold = (t: number) => at(t, [P, C], [R("d1", "standing_at", "dining_table"), R("d1", "holding", "d2")]);
    const drink = (t: number) => at(t, [P, C], [sit, ...sip]);
    const reuse = (more: GraphPhoto[]) => run([...drinkAndLeave, ...more]).map(s => s.household?.cup_motion?.action ?? null).filter(Boolean);
    expect(reuse([back(56_000), hold(58_000)])).toEqual(["leave", "return_and_hold"]);
    expect(reuse([back(56_000), drink(58_000)])).toEqual(["leave", "return_and_drink"]);
    // 돌아오는 길에 자리 답 없이 컵을 든 사진이 끼어도 떠남은 이어진다(실제 07: 51.7초 한 장 뒤 53.7초 컵은 다시 식탁 위)
    expect(reuse([at(54_000, [P, C], [R("d1", "holding", "d2")]), back(56_000), drink(58_000)])).toEqual(["leave", "return_and_drink"]);
    // 다른 사람 없이 돌아와도 식탁에 다가오지 않고(식탁에 서거나 앉지 않음) 들기만 하면 아니다
    expect(reuse([at(56_000, [P, C], [R("d1", "standing_at", "counter", "kitchen"), onTable]), hold(58_000)])).toEqual(["leave"]);
  });

  it("싱크대에 넣음: 컵 → 싱크대 안에 있다. 들고 있다가 함께 남아 있으면 아직 넣는 중이고, 손을 떼면 놓음이다", () => {
    const read = run([
      at(1000, [C], [R("camera_holder", "holding", "d2", "kitchen")]),
      at(3000, [C, SINK], [R("camera_holder", "holding", "d2", "kitchen"), R("d2", "inside", "d5", "kitchen")]),
      at(5000, [C, SINK], [R("d2", "inside", "d5", "kitchen")]),
    ]);
    expect(read[0]!.household?.cup_handling).toEqual({ cup: "d2", by: "camera_holder", action: "carry" });
    expect(read[1]!.household?.held_cup_over_basin).toMatchObject({ cup: "d2", sink: "d5", carry_ms: 1000 });
    expect(states(read[1]!, "d2")).toEqual(["in_hand"]);
    expect(read[2]!.household?.cup_handling).toEqual({ cup: "d2", by: "camera_holder", action: "place_in_sink" });
    expect(states(read[2]!, "d2")).toEqual(["in_sink"]);
    // 식탁 곁이 아닌 곳에 서서 든 컵은 들고 감, 입에 대고 있으면 들고 감이 아니다
    const stand = R("d1", "standing_at", "counter", "kitchen");
    expect(run([at(0, [P, C], [stand, R("d1", "holding", "d2")])])[0]!.household?.cup_handling).toEqual({ cup: "d2", by: "d1", action: "carry" });
    expect(run([at(0, [P, C], [stand, R("d1", "holding", "d2"), R("d1", "mouth_on", "d2")])])[0]!.household?.cup_handling ?? null).toBeNull();
    // 어디 서 있는지 답이 없는 사람이 든 컵은 들고 감이 아니다(실제 07 51.7초: 앞뒤 사진은 리모컨·식탁 위 컵)
    expect(run([at(0, [P, C], [R("d1", "holding", "d2")])])[0]!.household?.cup_handling ?? null).toBeNull();
  });

  it("TV: 비전 상태가 화면 사실이고, 리모컨을 들고 있는 사이 켜짐 → 꺼짐이면 사용자가 끈 것이다", () => {
    const seat = R("d1", "sitting_on", "couch");
    const photos = (holdRemote: boolean) => [
      at(0, [P, TV, REMOTE], [seat, R("d3", "turned_on"), R("d4", "placed_on", "couch")]),
      at(2000, [P, TV, REMOTE], [seat, R("d3", "turned_on"), holdRemote ? R("d1", "holding", "d4") : R("d4", "placed_on", "couch")]),
      at(4000, [P, TV, REMOTE], [seat, R("d3", "turned_off"), holdRemote ? R("d1", "holding", "d4") : R("d4", "placed_on", "couch")]),
    ];
    const read = run(photos(true));
    expect(states(read[0]!, "d3")).toEqual(["screen_on"]);
    expect(states(read[2]!, "d3")).toEqual(["screen_off"]);
    expect(read.map(s => s.household?.remote_off_tv ?? null)).toEqual([null, null, "d3"]);
    expect(run(photos(false)).map(s => s.household?.remote_off_tv ?? null)).toEqual([null, null, null]);
  });

  it("TV 보는 중: 소파에 앉아 있고 같은 사진의 TV가 켜짐이다. 시청 자리는 답에 소파가 나오면 보임, 없으면 모름이다", () => {
    const watching = run([at(0, [P, TV], [R("d1", "sitting_on", "couch"), R("d3", "turned_on")])])[0]!;
    expect(states(watching, "d1")).toEqual(expect.arrayContaining(["sitting", "on_sofa", "watching_tv"]));
    expect(watching.household?.people).toEqual([{ id: "d1", attention: "toward_tv" }]);
    expect(watching.household?.seats).toBe("clear");
    const off = run([at(0, [P, TV], [R("d1", "sitting_on", "couch"), R("d3", "turned_off")])])[0]!;
    expect(states(off, "d1")).not.toContain("watching_tv");
    expect(off.household?.people).toEqual([{ id: "d1", attention: "elsewhere" }]);
    const empty = run([at(0, [TV], [R("couch", "living_room"), R("d3", "turned_on")])])[0]!;
    expect(empty.household?.seats).toBe("clear");
    expect(run([at(0, [TV], [R("d3", "turned_on")])])[0]!.household?.seats).toBe("unknown");
  });

  it("치운 컵 기억이 있을 때만 식탁에 돌아와 서 있는 사람과 컵 없는 식탁이 cup_missing_on_return이다", () => {
    const base = at(90_000, [P], [R("d1", "standing_at", "dining_table"), R("dining_table", "living_room")], true);
    expect(run([base])[0]!.household?.cup_missing_on_return).toBe("d1");
    expect(run([{ ...base, memory: false }])[0]!.household?.cup_missing_on_return ?? null).toBeNull();
    const cup = at(90_000, [P, C], [R("d1", "standing_at", "dining_table"), onTable], true);
    expect(run([cup])[0]!.household?.cup_missing_on_return ?? null).toBeNull();
    // 의자에 앉았어도 식탁이 답에 없으면 식탁을 본 것이 아니다(모름)
    expect(run([at(90_000, [P], [R("d1", "sitting_on", "chair")], true)])[0]!.household?.cup_missing_on_return ?? null).toBeNull();
    expect(run([at(90_000, [P], [R("d1", "sitting_on", "chair"), R("dining_table", "living_room")], true)])[0]!.household?.cup_missing_on_return).toBe("d1");
  });

  it("장소 안 보임은 사람·물건 모두 이 사진에서 보이지 않음이다", () => {
    const read = run([at(0, [P, C], [R("d1", "not_visible"), R("d2", "not_visible")])])[0]!;
    expect(states(read, "d1")).toEqual(["not_visible"]);
    expect(states(read, "d2")).toEqual(["not_visible"]);
    expect(read.household?.people).toEqual([]);
  });

  it("내용물은 보일 때만 값이고, 따름 관계는 없다", () => {
    const read = run([at(0, [P, C], [R("d2", "empty"), onTable])])[0]!;
    expect(states(read, "d2")).toEqual(expect.arrayContaining(["empty", "interior_visible", "on_table"]));
    expect(states(run([at(0, [C], [R("d2", "contents_unknown"), onTable])])[0]!, "d2")).toEqual(expect.arrayContaining(["contents_unknown"]));
    expect(states(run([at(0, [C], [R("d2", "contents_unknown"), onTable])])[0]!, "d2")).not.toContain("interior_visible");
  });
});

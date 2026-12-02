// 트리거 판단용 키워드 글(판단 글): World State를 장면그래프 줄 세 가지({person}{방}, {물건}{상태}{방}, {person}{관계}{대상})로 쓰고,
// 바뀐 줄만 시각과 start·end로, 이어지는 줄은 [ongoing]으로 쓴다(2026-12-02 사용자 결정).
import { describe, expect, it } from "vitest";
import type { WorldChange, WorldFact, WorldFixture, WorldObject, WorldPerson, WorldView } from "../src/contract/world.js";
import { graphLines, KeywordGraph, SEAT_OUT_OF_VIEW, SEAT_VACANT } from "../src/brain/keyword/text.js";

const T = (h: number, m: number, s: number) => Date.UTC(2026, 10, 7, h - 9, m, s);
const NOW = T(21, 0, 10);
const fact = (value: string, since: number, o: Partial<WorldFact> = {}): WorldFact => ({ value, at_ms: NOW, since_ms: since, certainty: "confirmed", ...o });
const person = (p: Partial<WorldPerson> = {}): WorldPerson => ({
  visible: true, since_ms: T(21, 0, 0), last_seen_ms: NOW, count: 1, room: "living", room_label: "거실·복도", position: null, near: [], holding: [], position_ms: null,
  answered_ms: NOW, facts: {}, ...p,
});
const object = (id: string, cls: string, facts: WorldObject["facts"], o: Partial<WorldObject> = {}): WorldObject => ({
  id, cls, position: null, surface: null, surface_label: null, room: "living", error_m: null, status: "present", first_seen_ms: T(21, 0, 0), last_seen_ms: NOW,
  last_in_view_ms: NOW, facts, answered_ms: NOW, devices: [], closer_hold: false, followed_by: null, ...o,
} as WorldObject);
const view = (p: Partial<WorldPerson>, objects: WorldObject[] = [], fixtures: Partial<WorldFixture>[] = [], at = NOW): WorldView => ({
  at_ms: at, objects, fixtures, devices: [], eye: null, frame_ms: null, vlm_missing: 0, yolo_missing: 0, person: person(p),
} as unknown as WorldView);

describe("판단 글 줄 (장면그래프)", () => {
  it("마시는 순간: 사람 줄(방), 물건 줄(상태·방), 관계 줄(자세·들고 있음·마심)", () => {
    const cup = object("cup_2", "cup", { place: fact("in_hand", T(21, 0, 4)), contents: fact("has_contents", T(21, 0, 2)), contact: fact("drinking_from", T(21, 0, 8)) });
    const bottle = object("bottle_3", "bottle", { place: fact("on_table", T(21, 0, 1)) }, { room: "kitchen" });
    const w = view({ facts: { posture: fact("sitting", T(21, 0, 3)), posture_rel: fact("sitting_on.chair", T(21, 0, 3)) } }, [cup, bottle]);
    expect([...graphLines(w, { nowMs: NOW }).lines.keys()].sort()).toEqual([
      "{bottle_3}{contents_unknown}{kitchen}",
      "{cup_2}{has_contents}{living}",
      "{person}{drinking_from}{cup_2}",
      "{person}{holding}{cup_2}",
      "{person}{living}",
      "{person}{sitting_on}{chair}",
    ]);
  });

  it("확인 안 된 값(사진 한 장만 본 값)은 쓰지 않는다", () => {
    const cup = object("cup_2", "cup", { place: fact("on_table", T(21, 0, 1)), contact: fact("drinking_from", T(21, 0, 9), { certainty: "inferred" }) });
    const lines = [...graphLines(view({}, [cup]), { nowMs: NOW }).lines.keys()];
    expect(lines.some((l) => l.includes("drinking_from"))).toBe(false);
  });

  it("사람이 안 보이면: 자리는 보이는데 없음(left_seat), 자리가 화면 밖(seat_out_of_view). 관계 줄은 없다", () => {
    const cup = object("cup_2", "cup", { place: fact("on_table", T(21, 0, 1)), contact: fact("drinking_from", T(21, 0, 8)) });
    const left = [...graphLines(view({ visible: false, vacant: { since_ms: T(21, 0, 8), position: [1, 2], room: "living" } }, [cup]), { nowMs: NOW, lastPersonPlace: "living" }).lines.keys()];
    expect(left).toContain(`${SEAT_VACANT}{living}`);
    expect(left.some((l) => l.startsWith("{person}{drinking_from}"))).toBe(false);
    const away = [...graphLines(view({ visible: false, out_of_view: true }), { nowMs: NOW }).lines.keys()];
    expect(away).toEqual([`${SEAT_OUT_OF_VIEW}{unknown}`]);
  });

  it("장소는 사람·물건 모두 방(트윈)이다: 사진 AI의 놓인 곳·사람 자세는 쓰지 않고, 서 있는 곳은 관계로 쓴다", () => {
    const cup = object("cup_2", "cup", { place: fact("in_sink", T(21, 0, 1)), contents: fact("empty", T(21, 0, 2)) }, { room: "kitchen", surface: "sink_counter_kitchen", surface_part: "basin" });
    const w = view({ room: "kitchen", zone: { id: "dining", name: "식탁" }, facts: { posture: fact("standing", T(21, 0, 3)), posture_rel: fact("standing_at.sink", T(21, 0, 3)) } }, [cup]);
    expect([...graphLines(w, { nowMs: NOW }).lines.keys()].sort()).toEqual(["{cup_2}{empty}{kitchen}", "{person}{kitchen}", "{person}{standing_at}{sink}"]);
  });

  it("쓰러짐 의심(관절)은 {person}{fallen_on}{floor}", () => {
    const lines = [...graphLines(view({ facts: { posture: fact("fall_suspected", T(21, 0, 5)) } }), { nowMs: NOW }).lines.keys()];
    expect(lines).toContain("{person}{fallen_on}{floor}");
  });

  it("가전 설비 상태와 봄 관계", () => {
    const w = view({ facts: { posture_rel: fact("sitting_on.sofa", T(21, 0, 3)) } }, [],
      [{ id: "tv_living", cls: "tv", room: "living", facts: { screen: fact("screen_on", T(21, 0, 2)), gaze: fact("looking_at", T(21, 0, 5)) } } as Partial<WorldFixture>]);
    const lines = [...graphLines(w, { nowMs: NOW }).lines.keys()];
    expect(lines).toContain("{tv_living}{screen_on}{living}");
    expect(lines).toContain("{person}{looking_at}{tv_living}");
  });
});

describe("판단 글 (바뀐 줄만 시각과 함께)", () => {
  const sitting = { facts: { posture_rel: fact("sitting_on.chair", T(21, 0, 3)) } };
  const cupWith = (contact?: WorldFact) => object("cup_2", "cup", { place: fact("in_hand", T(21, 0, 4)), contents: fact("has_contents", T(21, 0, 2)), ...(contact ? { contact } : {}) });

  it("생긴 줄은 start, 없어진 줄은 end로 쓰고, 이어지는 줄은 [ongoing] 한 줄이다", () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    g.text(view(sitting, [cupWith()], [], T(21, 0, 6)), [], T(21, 0, 6));
    const drinking = g.text(view(sitting, [cupWith(fact("drinking_from", T(21, 0, 7)))], [], T(21, 0, 8)), [], T(21, 0, 8));
    expect(drinking).toContain("21:00:07 start {person}{drinking_from}{cup_2}");
    expect(drinking).toContain("[ongoing] {person}{sitting_on}{chair} since 21:00:03 (5s)");
    // 한 번 안 나온 것만으로는 끝나지 않는다(2장 연속 안 나와야 없어짐)
    const once = g.text(view(sitting, [cupWith()], [], T(21, 0, 10)), [], T(21, 0, 10));
    expect(once).toContain("[ongoing] {person}{drinking_from}{cup_2}");
    expect(once).not.toContain("end {person}{drinking_from}");
    // 같은 줄을 2초마다 다시 쓰지 않는다: 창 안의 start 줄 하나와 [ongoing] 줄 하나뿐
    expect(once.split("\n").filter((l) => l.includes("{person}{sitting_on}"))).toEqual(["21:00:03 start {person}{sitting_on}{chair}", "[ongoing] {person}{sitting_on}{chair} since 21:00:03 (7s)"]);
    const twice = g.text(view(sitting, [cupWith()], [], T(21, 0, 12)), [], T(21, 0, 12));
    expect(twice).toContain("21:00:07 start {person}{drinking_from}{cup_2}");
    expect(twice).toContain("21:00:10 end {person}{drinking_from}{cup_2}");
    expect(twice).not.toContain("[ongoing] {person}{drinking_from}");
  });

  it("사진 한 장만 다르게 본 값(확정 아님)으로는 확정된 자세 관계가 바뀌지 않는다", () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    g.text(view(sitting, [], [], T(21, 0, 6)), [], T(21, 0, 6));
    const flicker = { facts: { posture_rel: fact("standing_at.table", T(21, 0, 7), { certainty: "inferred" }) } };
    const text = g.text(view(flicker, [], [], T(21, 0, 8)), [], T(21, 0, 8));
    expect(text).toContain("[ongoing] {person}{sitting_on}{chair}");
    expect(text).not.toContain("end {person}{sitting_on}");
    expect(text).not.toContain("{person}{standing_at}");
  });

  it("start·end 줄은 창(기본 10초)이 지나면 빠진다", () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    g.text(view(sitting, [cupWith(fact("drinking_from", T(21, 0, 7)))], [], T(21, 0, 8)), [], T(21, 0, 8));
    g.text(view(sitting, [cupWith()], [], T(21, 0, 10)), [], T(21, 0, 10));
    g.text(view(sitting, [cupWith()], [], T(21, 0, 12)), [], T(21, 0, 12));
    expect(g.text(view(sitting, [cupWith()], [], T(21, 0, 30)), [], T(21, 0, 30))).not.toContain("drinking_from");
  });

  it("들은 말 줄은 그대로 남긴다(말 트리거)", () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    const heard: WorldChange = { kind: "heard", at_ms: T(21, 0, 4), subject: "x", text: "사람이 말함: 「아 덥다」", meaningful: false };
    const vlm: WorldChange = { kind: "vlm", at_ms: T(21, 0, 4), subject: "x", text: "VLM: 사람이 앉아 있다", meaningful: false };
    const text = g.text(view(sitting), [heard, vlm], NOW);
    expect(text).toContain("21:00:04 사람이 말함: 「아 덥다」");
    expect(text).not.toContain("VLM:");
  });
});

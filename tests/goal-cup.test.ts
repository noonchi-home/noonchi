// tests/goal-cup.test.ts
// 컵 사건 기록: 식탁에서 컵을 쓰고 떠남(1초 넘게 이어짐) → 그 뒤 300초 안의 첫 결과 하나(직접 치움 · 다시 마심 · 치운 뒤 돌아옴 · 그대로).
import { describe, expect, it } from "vitest";
import { CupObservation, CUP_WINDOW_MS } from "../src/goal/cup.js";
import { HomeCup } from "../src/server/home/cup.js";
import type { HomeCore } from "../src/server/home/core.js";
import { ManualLearning } from "../src/brain/manual/store.js";
import type { CupEvent } from "../src/contract/cup.js";
import { cupChecks, secOfDay, type CupDay } from "../src/brain/history/cup-rules.js";
import type { MealEvidence } from "../src/goal/triggers.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";

const MEAL = (zone: string | null, o: { count?: number; outside?: boolean } = {}): MealEvidence =>
  ({ rev: 1, count: o.count ?? 1, zone, ...(o.outside ? { outsideZones: true } : {}), watching: false, dining: ["dining_seat"], surfaces: ["table_1"] });
const fact = (value: string, at: number) => ({ value, at_ms: at, since_ms: at, certainty: "confirmed" as const });
type Place = "on_table" | "in_hand" | "in_sink";
const cup = (place: Place, at: number, id = "cup_1", followed: string | null = null): WorldObject => ({
  id, cls: "cup", position: [0, 0.75, 0], surface: place === "in_sink" ? "sink_1" : place === "on_table" ? "table_1" : null, surface_label: null, room: "living", error_m: null,
  status: followed ? "gone" : "present", first_seen_ms: 0, last_seen_ms: at, last_in_view_ms: at, facts: { place: fact(place, at) }, answered_ms: at, devices: [], closer_hold: false, followed_by: followed,
} as unknown as WorldObject);
function view(at: number, o: { visible: boolean; act?: string; objects: WorldObject[]; count?: number; holding?: string[] }): WorldView {
  return {
    at_ms: at, objects: o.objects, fixtures: [], devices: [], eye: null, frame_ms: at, vlm_missing: 0, yolo_missing: 0,
    person: { visible: o.visible, since_ms: at, last_seen_ms: o.visible ? at : at - 500, count: o.visible ? (o.count ?? 1) : 0, room: "living", room_label: "거실", position: null, position_ms: null,
      near: [], holding: o.holding ?? [], facts: o.act ? { activity: fact(o.act, at) } : {}, answered_ms: at },
  } as unknown as WorldView;
}
type Step = [number, WorldView, MealEvidence | null, boolean];
function run(steps: Step[]): string[] {
  const out: CupEvent[] = [];
  const w = new CupObservation("h", (e) => out.push(e));
  for (const [at, v, meal, assisting] of steps) w.observe(v, meal, assisting, at);
  return out.map((e) => (e.kind === "put_away" ? `put_away:${e.by}` : e.kind));
}
function observeHome(steps: Step[], ref = (_at: number) => "one-take") {
  const manual = new ManualLearning(":memory:", "resident", "h");
  let now = 0;
  const wiring = {
    manual, epoch:{boot:"test",home:"h"}, twin:{home:{id:"h"}}, scene:{stations:{meal_watch:"dining"}},
    out:{}, nowMs:()=>now, goalFacts:{meal:MEAL(null)},
    phone:{acceptsLiveActions:()=>false, videoRun:()=>undefined,
      cameraInput:(_:string,at:number)=>({source:"video",evidence:{ref:ref(at),offsetMs:at,medium:"video"}})},
  };
  const home = new HomeCup(wiring as unknown as HomeCore);
  try {
    for (const [at, v, meal] of steps) {
      now = at;
      wiring.goalFacts.meal = meal!;
      home.see(v);
    }
    return manual.snapshot().entries.flatMap(e=>e.observation ? [e.observation] : []);
  } finally { manual.close(); }
}
const drinking = (t: number, id = "cup_1"): Step => [t, view(t, { visible: true, act: "drinking", objects: [cup("on_table", t, id)] }), MEAL("dining_seat"), false];
const away = (t: number, place: Place = "on_table", assisting = false, count?: number): Step =>
  [t, view(t, { visible: count !== undefined, count, objects: [cup(place, t)] }), MEAL(null), assisting];
/** 떠난 뒤 1초 넘게 안 보임(cup_left가 나는 두 사진). */
const left = (t: number): Step[] => [away(t), away(t + 1200)];

describe("컵 사건", () => {
  it("① 마신 뒤 컵을 내려놓고, 컵을 든 채 식탁 구역 밖으로 가서 싱크대에 놓음: cup_left 다음 put_away resident", () => {
    expect(run([
      drinking(1000),
      [3000, view(3000, { visible: true, act: "standing", objects: [cup("on_table", 3000)] }), MEAL("dining_seat"), false],
      [5000, view(5000, { visible: true, act: "walking", objects: [cup("in_hand", 5000)], holding: ["cup_1"] }), MEAL("kitchen_entry"), false],
      [6500, view(6500, { visible: true, act: "walking", objects: [cup("in_hand", 6500)], holding: ["cup_1"] }), MEAL(null, { outside: true }), false],
      [9000, view(9000, { visible: false, objects: [cup("in_sink", 9000)] }), MEAL(null), false],
    ])).toEqual(["cup_left", "put_away:resident"]);
  });
  it("④ 돌아와 같은 컵으로 다시 마심: reused", () => {
    expect(run([drinking(1000), ...left(5000), drinking(60_000)])).toEqual(["cup_left", "reused"]);
  });
  it("돌아와 마신 컵은 추적 ID가 이어져야 원래 컵의 재사용이다", () => {
    const other = drinking(60_000, "cup_2");
    expect(run([drinking(1000), ...left(5000), other])).toEqual(["cup_left"]);
    other[1].objects.push(cup("on_table", 5000, "cup_1", "cup_2"));
    expect(run([drinking(1000), ...left(5000), other])).toEqual(["cup_left", "reused"]);
  });
  it("같은 자리에 돌아와 원래 컵에 다시 따른 사진만 재사용으로 남긴다", () => {
    const back = (at: number, from?: number, id = "cup_1", end = at): Step => {
      const target = cup("on_table", at, id);
      if (from !== undefined) Object.assign(target, {last_use:{kind:"poured", from_ms:from, at_ms:end}});
      return [at, view(at, {visible:true, act:"standing", objects:[target]}), MEAL("dining_seat"), false];
    };
    const steps = [drinking(1000), ...left(5000), back(52_000)];
    expect(run([...steps, back(64_000, 54_000)])).toEqual(["cup_left", "reused"]);
    expect(run([...steps, back(64_000, 45_000), back(69_000, 54_000, "cup_2")])).toEqual(["cup_left"]);
    expect(run([...steps, back(70_000, 52_000, "cup_1", 55_000)])).toEqual(["cup_left"]);
  });
  it("다른 새 컵이 싱크대에 나타나도 원래 컵을 정리한 것으로 배우지 않는다", () => {
    const seen: Step = [9000, view(9000, {visible:false, objects:[cup("in_sink",9000,"cup_2")]}), MEAL(null),false];
    expect(run([drinking(1000), ...left(5000), seen])).toEqual(["cup_left"]);
  });
  it("새 촬영본에 싱크대 컵이 보여도 이전 촬영에서 떠난 컵과 이어 붙이지 않는다", () => {
    const ref = (at:number) => at < 10_000 ? "take-one" : "take-two";
    const observations = observeHome([drinking(1000), ...left(3000), away(11_000,"in_sink"), drinking(12_000), ...left(13_000)], ref);
    const signals = observations.filter(o=>o.scene === "take-two").map(o=>o.signal);
    expect(signals).not.toContain("cup_in_sink");
    expect(signals).toContain("drinking");
    expect(signals).toContain("cup_left");
  });
  it.each(["resident","performer",undefined] as const)("확인된 컵 운반·놓기 주체 %s를 학습 원장에 기록한다", actor => {
    const steps: Step[] = [drinking(1000), ...left(3000)];
    for (const [at,action,place] of [[6500,"carry","in_hand"],[9000,"place_in_sink","in_sink"]] as const) {
      const target = cup(place, at);
      if (actor) target.handling = {actor,action,at_ms:at};
      steps.push([at,view(at,{visible:false,objects:[target]}),MEAL(null),false]);
    }
    const observations = observeHome(steps);
    const carries = observations.filter(o=>o.signal.startsWith("cup_carried"));
    expect(carries.map(o=>o.actor)).toEqual(actor ? [actor] : []);
    expect(observations.find(o=>o.signal === "cup_in_sink")?.actor).toBe(actor ?? "unknown");
  });
  it("③ 컵 치우기 계획이 치운 뒤 300초 안에 돌아옴: put_away assistance 다음 missed", () => {
    expect(run([drinking(1000), ...left(5000), away(20_000, "in_sink", true),
      [90_000, view(90_000, { visible: true, act: "walking", objects: [cup("in_sink", 90_000)] }), MEAL("dining_seat"), false]]))
      .toEqual(["cup_left", "put_away:assistance", "missed"]);
  });
  it("계획이 끝난 뒤(assisting 거짓)에 싱크대 사진이 와도 assistance이고, 그 뒤 돌아오면 missed", () => {
    expect(run([drinking(1000), ...left(5000), away(15_000, "on_table", true), away(25_000, "in_sink", false),
      [90_000, view(90_000, { visible: true, act: "walking", objects: [cup("in_sink", 90_000)] }), MEAL("dining_seat"), false]]))
      .toEqual(["cup_left", "put_away:assistance", "missed"]);
  });
  it("계획 실행 중에는 사람이 둘로 보여도(시연자 손) ③ 사건이 남는다", () => {
    expect(run([drinking(1000), ...left(5000),
      [15_000, view(15_000, { visible: true, count: 2, objects: [cup("in_hand", 15_000)] }), MEAL(null, { count: 2 }), true],
      away(25_000, "in_sink", true),
      [90_000, view(90_000, { visible: true, act: "walking", objects: [cup("in_sink", 90_000)] }), MEAL("dining_seat"), false]]))
      .toEqual(["cup_left", "put_away:assistance", "missed"]);
  });
  it("300초 동안 아무 일 없이 컵이 식탁에 남음: stayed", () => {
    const end = 5000 + CUP_WINDOW_MS + 1;
    expect(run([drinking(1000), ...left(5000), away(end)])).toEqual(["cup_left", "stayed"]);
  });
  it("300초 창이 지난 뒤 본 stayed도 창 끝 시각으로 나서 밤 셈에서 「따라오지 않음」이다(떠난 뒤 300.4초에 봄)", () => {
    const out: CupEvent[] = [];
    const w = new CupObservation("h", (e) => out.push(e));
    for (const [at, v, meal, assisting] of [drinking(1000), ...left(5600), away(5600 + 300_400)]) w.observe(v, meal, assisting, at);
    expect(out.map((e) => [e.kind, e.atMs])).toEqual([["cup_left", 5600], ["stayed", 5600 + CUP_WINDOW_MS]]);
    const day: CupDay = { day: "2026-11-10", start: 0, end: 400, robot: [], events: out.map((e) => ({ ...e, sec: secOfDay(e.atMs, 0) })) };
    expect(cupChecks([day]).leave.moments.map((m) => [m.outcome, m.verdict])).toEqual([["stayed", "not_followed"]]);
  });
  it("떠남이 1초를 넘지 않고 돌아오거나, 사진 사이에 구역 없는(zone null) 프레임이 끼면 사건이 없다", () => {
    expect(run([drinking(1000), away(5000), drinking(5600)])).toEqual([]);
    expect(run([drinking(1000), [3000, view(3000, { visible: true, act: "drinking", objects: [cup("on_table", 3000)] }), MEAL(null), false],
      [5000, view(5000, { visible: true, act: "drinking", objects: [cup("on_table", 5000)] }), MEAL(null), false], drinking(7000)])).toEqual([]);
  });
  it("떠남이 1초 안이어도 다른 집 사진 두 장에서 보이면 cup_left", () => {
    const photo = (t: number, at: number): Step => { const v = away(t); (v[1] as { household_photo?: unknown }).household_photo = { at_ms: at }; return v; };
    expect(run([drinking(1000), photo(5000, 4900), photo(5400, 5300)])).toEqual(["cup_left"]);
    expect(run([drinking(1000), photo(5000, 4900), photo(5400, 4900)])).toEqual([]);
  });
  it("사람이 둘이면(도움 전) 그 사건을 버린다", () => {
    expect(run([[1000, view(1000, { visible: true, act: "drinking", count: 2, objects: [cup("on_table", 1000)] }), MEAL("dining_seat", { count: 2 }), false], ...left(5000)])).toEqual([]);
  });
  it("떠나기 전부터 싱크대에 있던 컵은 put_away가 아니다", () => {
    const both = (t: number, visible: boolean, act?: string): WorldView => view(t, { visible, act, objects: [cup("on_table", t), cup("in_sink", t, "cup_9")] });
    expect(run([
      [1000, both(1000, true, "drinking"), MEAL("dining_seat"), false],
      [5000, both(5000, false), MEAL(null), false],
      [6500, both(6500, false), MEAL(null), false],
      [9000, both(9000, false), MEAL(null), false],
    ])).toEqual(["cup_left"]);
  });
});

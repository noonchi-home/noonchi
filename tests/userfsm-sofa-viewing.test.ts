import { describe, expect, it } from "vitest";
import type { SceneRelation } from "../src/contract/observe.js";
import { WATCH_EDGE } from "../src/brain/manual/reflection.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import { parseGraph, graphText } from "../src/observe/scene.js";
import { HomeTrace } from "../src/server/home/trace.js";
import { SceneGraphReader } from "../src/world/state/scene-graph.js";
import { WorldState } from "../src/world/state/world.js";
import { engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";

const TV = "living-tv";
const ON = "tv on";
const OFF = "tv off";
const DRINK = "drinking ongoing";
const WATCH = "watching_tv ongoing";
const drinkFsm: UserFsm = { states: [
  { id: DRINK, timerSec: 10, next: [
    { on: ["left seat(chair)"], action: "Start_Timer", to: DRINK },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    WATCH_EDGE,
  ] },
  { id: "drinking done", next: [{ on: ["drinking started"], to: DRINK }] },
  { id: WATCH, next: [{ on: ["left seat(sofa)"], to: "watching_tv done" }] },
  { id: "watching_tv done", next: [] },
] };

function drinking(fsm = drinkFsm) {
  const runner = new UserFsmRunner(fsm);
  runner.camera({ t: 1000, trigger: "drinking started" });
  runner.camera({ t: 2000, trigger: "left seat(chair)" });
  return runner;
}

const power = (runner: UserFsmRunner, t: number, trigger = ON, deviceId = TV) => runner.appliance({ t, trigger, deviceId });
const watch = (runner: UserFsmRunner, t: number, deviceId = TV) =>
  runner.observeSofa({ t, frame_id: "frame-" + t, observation: { kind: "watching", device_id: deviceId, person_id: "person" } });
const actions = (events: ReturnType<UserFsmRunner["clock"]>) => events.filter(h => h.kind === "action");
const capture = (runner: UserFsmRunner, t: number, trigger = "none") => runner.camera({ t, trigger });

describe("TV-triggered cup cleanup", () => {
  it("does not turn sitting plus power into a timer cancellation or cup cleanup", () => {
    const runner = drinking();
    capture(runner, 3000, "sat down(sofa)");
    power(runner, 4000);
    const happened = capture(runner, 5000);
    expect(happened.filter(h => h.kind === "timer_stop" || h.kind === "action")).toEqual([]);
    expect(runner.timerEnds()).toEqual({ drinking: 12000 });
    expect(actions(runner.clock(12000))).toEqual([]);
  });

  it.each([true, false])("executes once after both capture times are reached (power first: %s)", (powerFirst) => {
    const runner = drinking();
    if (powerFirst) power(runner, 3000);
    else watch(runner, 3000);
    expect(actions(capture(runner, 3500))).toEqual([]);
    if (powerFirst) watch(runner, 4000);
    else power(runner, 4000);
    const effects = capture(runner, 4200).filter(h => h.kind === "timer_stop" || h.kind === "action");
    expect(effects).toMatchObject([
      { t: 4000, kind: "timer_stop", viewing: { device_id: TV, power_on_ms: powerFirst ? 3000 : 4000, watching_ms: powerFirst ? 4000 : 3000 } },
      { t: 4000, kind: "action", action: "clear cup", viewing: { device_id: TV } },
    ]);
    expect(runner.timerEnd()).toBeNull();
    watch(runner, 4300);
    expect(actions(capture(runner, 4400))).toEqual([]);
  });

  it("blocks TV-only learned cleanup and guessed state, including at the drinking deadline", () => {
    const fsm = structuredClone(drinkFsm);
    fsm.states[0]!.next[2] = { on: [ON], action: "clear cup", to: WATCH };
    const runner = drinking(fsm);
    power(runner, 4000);
    for (const t of [5000, 6000]) {
      expect(actions(runner.camera({ t, trigger: "none", state: WATCH }))).toEqual([]);
      expect(runner.state).toBe(DRINK);
    }
    expect(actions(runner.clock(12000))).toEqual([]);
    watch(runner, 12500);
    expect(actions(capture(runner, 12600))).toHaveLength(1);
  });

  it("leaves an independent drink timeout in place with no TV ON, including with a photo at the deadline", () => {
    expect(actions(drinking().clock(12000))).toMatchObject([{ trigger: "Timeout", action: "clear cup" }]);
    expect(actions(capture(drinking(), 12000, "seat out of view"))).toMatchObject([{ trigger: "Timeout", action: "clear cup" }]);
  });

  it("stops only the drink countdown when another activity has a pending timeout", () => {
    const fsm = structuredClone(drinkFsm);
    fsm.states.push({ id: "reading ongoing", timerSec: 15, next: [
      { on: ["left seat(armchair)"], action: "Start_Timer", to: "reading ongoing" },
      { on: ["Timeout"], action: "turn off tv", to: "reading done" },
    ] }, { id: "reading done", next: [] });
    const runner = drinking(fsm);
    runner.camera({ t: 3000, trigger: "none", states: ["reading ongoing"] });
    runner.camera({ t: 4000, trigger: "none", states: ["reading ongoing"] });
    // Entering a second activity can end its source's timer. Start each timer from its own state.
    capture(runner, 4100, "left seat(chair)");
    capture(runner, 4200, "left seat(armchair)");
    expect(runner.timerEnds()).toEqual({ drinking: 14100, reading: 19200 });
    power(runner, 4500);
    watch(runner, 4600);
    expect(actions(capture(runner, 4700))).toHaveLength(1);
    expect(runner.timerEnds()).toEqual({ reading: 19200 });
  });

  it("releases a deferred drinking deadline when the TV turns off without watching", () => {
    const runner = drinking();
    power(runner, 4000);
    expect(actions(runner.clock(12000))).toEqual([]);
    expect(runner.timerEnds()).toEqual({ drinking: 12000 });
    power(runner, 13000, OFF);
    expect(actions(runner.clock(13000))).toMatchObject([{ t: 13000, trigger: "Timeout", action: "clear cup" }]);
  });

  it("uses both capture times when late viewing arrives after a power-only judgment", () => {
    const runner = drinking();
    power(runner, 10000);
    expect(actions(runner.clock(10000))).toEqual([]);
    watch(runner, 9000);
    expect(actions(capture(runner, 9000))).toMatchObject([{ t: 10000, viewing: { watching_ms: 9000, power_on_ms: 10000 } }]);
    expect(actions(runner.clock(11000))).toEqual([]);
  });

  it("expires a late viewing frame relative to the time the runner accepts the pair", () => {
    const runner = drinking();
    power(runner, 10000);
    runner.clock(10000);
    watch(runner, 9000);
    expect(actions(runner.clock(15001))).toEqual([]);
  });

  it("writes standalone power, viewing with both facts, and the timer and state changes without an old-state output", () => {
    const runner = drinking();
    power(runner, 4000);
    watch(runner, 3900);
    const happened = capture(runner, 4100);
    const trace = new HomeTrace("watch", () => 4100, () => {});
    trace.userFsm({ observed_ms: 4100, trigger: "none", rejected: [], state: runner.state, happened });
    const rows = trace.snapshot().rows;
    expect(rows[0]).toMatchObject({ input: "가전 신호", output: "TV 켜짐" });
    expect(rows[1]).toMatchObject({ input: "TV 켜짐 + 소파에서 TV 시청", output: "소파에서 TV 시청" });
    expect(rows[2]?.refs.timer_activity).toBe("drinking");
    expect(rows[3]?.refs.previous_state).toBe(DRINK);
    expect(rows.slice(2).map(row => [row.cause_id, row.input, row.output])).toEqual([
      [rows[1]!.id, "TV 켜짐 + 소파에서 TV 시청", "타이머 멈춤"],
      [rows[1]!.id, "TV 켜짐 + 소파에서 TV 시청", "TV 시청 중"],
    ]);
  });

  it.each(["TV off", "sofa leave", "contradiction", "dark screen", "different TV", "old observation", "unproven power"])("rejects viewing after %s", (which) => {
    const runner = drinking();
    watch(runner, 3000);
    capture(runner, 3000);
    if (which === "TV off") power(runner, 3500, OFF);
    if (which === "sofa leave") capture(runner, 3500, "left seat(sofa)");
    if (which === "contradiction") runner.observeSofa({ t: 3500, frame_id: "departed", observation: { kind: "not_watching" } });
    if (which === "dark screen") runner.observeSofa({ t: 3500, frame_id: "dark", observation: { kind: "screen_off", device_id: TV } });
    if (which === "unproven power") runner.appliance({ t: 4000, trigger: ON });
    else power(runner, which === "old observation" ? 10000 : 4000, ON, which === "different TV" ? "other-tv" : TV);
    expect(actions(capture(runner, 10001))).toEqual([]);
    expect(runner.timerEnds()).toEqual({ drinking: 12000 });
  });
});

const relation = (subject: string, name: string, object: string): SceneRelation =>
  ({ subject, relation: name, object, place: "living_room" });

function photo(seat: "couch" | "chair", target?: string | null, reviewed?: { device: string; person: string }, original = true) {
  const world = new WorldState({
    surfaces: () => [], floorAt: () => 0, roomAt: () => null,
    devices: () => [{ id: TV, kind: "tv", label: TV, room: "living" }],
  });
  const frame = { ...engineFrame("photo", 3000), verified_source_image: "clip", registered_panel: { device: TV, box: [40, 40, 100, 80] as [number, number, number, number] } };
  const detections = [det("person", 1, [180, 40, 110, 200]), det("tv", 1, [40, 40, 100, 80])];
  const input = [{ id: "d1", class: "person", box: [180, 40, 110, 200] as const }, { id: "d2", class: "tv", box: [40, 40, 100, 80] as const }];
  const graph = parseGraph(JSON.stringify({
    ...JSON.parse(graphText([relation("d1", "sitting_on", seat), relation("d2", "turned_on", "none")])),
    ...(target !== undefined ? { tv_attention: { person: "d1", target } } : {}),
  }), input);
  const scene = new SceneGraphReader().read({ frameId: frame.id, at: frame.capturedAtMs, width: frame.width, height: frame.height, dets: input, graph });
  const ids = world.applyDetections(frame, detections).ids;
  world.applyScene(frame.id, frame.capturedAtMs, { ...scene, reviewed_tv_attention: reviewed },
    ids, undefined, frame.capturedAtMs, undefined, undefined, original ? "clip" : undefined);
  return world.householdNow();
}

describe("sofa viewing observation", () => {
  it("reports the detected resident and registered TV when the sofa and attention are both visible", () => {
    expect(photo("couch", "d2")?.sofa_viewing).toEqual({ kind: "watching", device_id: TV, person_id: "person" });
  });

  it("accepts a reviewed same-source sofa gaze only for the detected resident and known lit screen", () => {
    const review = { device: TV, person: "d1" };
    expect(photo("couch", undefined, review)?.sofa_viewing).toEqual({ kind: "watching", device_id: TV, person_id: "person" });
    expect(photo("couch", undefined, { ...review, person: "d3" })?.sofa_viewing).toBeUndefined();
    expect(photo("couch", undefined, { ...review, device: "other-tv" })?.sofa_viewing).toBeUndefined();
    expect(photo("couch", undefined, review, false)?.sofa_viewing).toBeUndefined();
    expect(photo("couch", null, review)?.sofa_viewing).toEqual({ kind: "not_watching" });
  });

  it("keeps a lit screen and sitting alone ambiguous, and rejects a chair or visible looking away", () => {
    expect(photo("couch")?.sofa_viewing).toBeUndefined();
    expect(photo("chair", "d2")?.sofa_viewing).toEqual({ kind: "not_watching" });
    expect(photo("couch", null)?.sofa_viewing).toEqual({ kind: "not_watching" });
  });
});

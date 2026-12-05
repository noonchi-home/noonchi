import { describe, expect, it } from "vitest";
import { openingRule, replay, timeBounds } from "../scripts/offline-model-bypass.js";

const lines = "00:00:01 start {person}{not_visible}\n[ongoing] {person}{not_visible} since 00:00:01 (0s)";
const absent = { text: lines, first: true, quiet: true, at: 1987 };
const fsm = { states: [
  { id: "drinking ongoing", timerSec: 1, next: [
    { on: ["drinking started"], to: "drinking ongoing" },
    { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
  ] },
  { id: "drinking done", next: [] },
  { id: "watching_tv ongoing", next: [] },
] };

describe("offline bypass", () => {
  it("requires a fresh empty scene, a sole camera change and positive speech coverage", () => {
    expect(openingRule(absent, 0)).toEqual({ t: 1000, trigger: "person disappeared",
      evidence: { class: "person", attribute: "place", to: "not_visible" } });
    for (const x of [
      { ...absent, first: false }, { ...absent, quiet: false },
      { ...absent, text: lines + "\n00:00:01 사람이 말함: 「물」" },
      { ...absent, text: lines + "\n00:00:01 start {person}{holding}{cup_1}" },
      { ...absent, text: "" }, { ...absent, at: 2000 },
    ]) expect(openingRule(x, 0)).toBeNull();
  });

  it("retains both reported activities, a speech trigger, an unknown state and a clock-only action", () => {
    const lane = replay(fsm);
    lane.camera({ t: 10, trigger: "drinking started", states: ["drinking ongoing", "watching_tv ongoing"] });
    const second = lane.camera({ t: 20, trigger: "called the robot", states: ["drinking ongoing", "watching_tv ongoing"] });
    expect(second.activities).toEqual({ drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" });
    expect(second.happened[0]).toMatchObject({ trigger: "called the robot", kind: "ignore" });
    const timer = lane.camera({ t: 30, trigger: "left seat(chair)", state: "reading ongoing" });
    expect(timer.timer_ends).toEqual({ drinking: 1030 });
    const unknown = lane.camera({ t: 40, trigger: "none", state: "reading ongoing" });
    expect(unknown.happened[0]).toMatchObject({ kind: "unknown_state", to: "reading ongoing" });
    const alarm = lane.clock(1030);
    expect(alarm.happened[0]).toMatchObject({ t: 1030, kind: "action", action: "clear cup" });
    expect(alarm.timer_ends).toEqual({});
    expect(alarm.activities).toEqual({ watching_tv: "watching_tv ongoing" });
  });

  it("bounds an unstamped camera change using adjacent trigger times, never a none photo as a lower bound", () => {
    expect(timeBounds([
      { observed_ms: 1500, trigger: "first", happened: [{ t: 1000, trigger: "first" }] },
      { observed_ms: 3100, trigger: "none", happened: [] },
      { observed_ms: 4150, trigger: "silent loop", happened: [] },
      { observed_ms: 5100, trigger: "later", happened: [{ t: 3500, trigger: "later" }] },
    ])[2]).toEqual([1000, 3500]);
  });
});

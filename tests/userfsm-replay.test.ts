import { describe, expect, it } from "vitest";
import type { LlmMessage } from "../src/brain/llm/index.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { replayDay, type ReplayLists } from "../src/brain/userfsm/replay.js";

const lists: ReplayLists = {
  states: ["drinking ongoing", "drinking done", "watching_tv ongoing", "watching_tv done"],
  cameraTriggers: [{ name: "자리 떠남–소파", rule: "…" }, { name: "컵으로 마심", rule: "…" }, { name: "소파에 앉음", rule: "…" }],
  applianceTriggers: ["tv on", "tv off"],
  actions: ["clear cup", "turn on tv", "turn off tv"],
};
const night: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 10, next: [
    { on: ["자리 떠남–소파"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    { on: ["tv on"], action: "clear cup", to: "watching_tv ongoing" },
  ] },
  { id: "drinking done", next: [] },
  { id: "watching_tv ongoing", next: [] },
  { id: "watching_tv done", next: [] },
] };
const s = (sec: number) => Date.parse("2026-12-01T21:00:00+09:00") + sec * 1000;

/** 낮 판단은 정해 둔 답을, 밤(reflector)은 정해 둔 FSM을 돌려주는 가짜 LLM. */
const fakeLlm = (day: string[], fsm: UserFsm) => ({
  complete: async (_m: LlmMessage[], _g: unknown, role: string) => (role === "reflector" ? JSON.stringify(fsm) : day.shift() ?? '{"state":"unknown","trigger":"none"}'),
});
const say = (state: string, trigger: string) => JSON.stringify({ state, trigger });

describe("영상 다시 돌리기", () => {
  it("첫날은 관찰만 하고 밤에 FSM을 만든다. 둘째 날은 그 FSM으로 가전 트리거까지 시각 순서로 처리해 돕는다", async () => {
    const day1 = await replayDay(fakeLlm([say("drinking ongoing", "컵으로 마심"), say("drinking ongoing", "none")], night), lists, { states: [] }, [
      { t: s(0), text: "21:00:00 사람 마시는 중" },
      { t: s(2), text: "21:00:00 사람 마시는 중" },
    ]);
    expect(day1.happened.filter((h) => h.kind === "action")).toEqual([]);
    expect(day1.night).toMatchObject({ fsm: night, kept: false });

    const day2 = await replayDay(fakeLlm([say("drinking ongoing", "컵으로 마심"), say("drinking ongoing", "none"), say("unknown", "none")], night), lists, day1.night.fsm, [
      { t: s(100), text: "21:01:40 사람 마시는 중" },
      { t: s(102), text: "21:01:40 사람 마시는 중" },
      { t: s(103), appliance: "tv on", device_id: "tv" },
      { t: s(104), text: "21:01:43 tv on" },
    ]);
    expect(day2.happened.filter((h) => h.kind === "action" || h.kind === "move")).toEqual([]);
    expect(day2.picked.map((p) => p.text)).toEqual(["21:01:40 사람 마시는 중", "21:01:40 사람 마시는 중", "21:01:43 tv on"]);

    const withViewing = await replayDay(fakeLlm([say("drinking ongoing", "none"), say("drinking ongoing", "none")], night),
      lists, day1.night.fsm, [
        { t: s(100), text: "드링킹" },
        { t: s(102), text: "드링킹" },
        { t: s(103), appliance: "tv on", device_id: "tv" },
        { t: s(104), text: "사용자 관찰", sofa_viewing: { frame_id: "photo-104",
          observation: { kind: "watching", device_id: "tv", person_id: "person" } } },
      ]);
    expect(withViewing.happened.filter(h => h.kind === "action")).toMatchObject([{
      t: s(104), trigger: "watching tv from sofa", action: "clear cup",
      viewing: { device_id: "tv", person_id: "person", frame_id: "photo-104", power_on_ms: s(103), watching_ms: s(104) },
    }]);
  });

  it("accepts verified power after the last sofa-viewing photo without another camera frame", async () => {
    const replay = await replayDay(fakeLlm([say("drinking ongoing", "none"), say("drinking ongoing", "none")], night),
      lists, night, [
        { t: s(100), text: "드링킹" },
        { t: s(102), text: "드링킹" },
        { t: s(103), text: "사용자 관찰", sofa_viewing: { frame_id: "photo-103",
          observation: { kind: "watching", device_id: "tv", person_id: "person" } } },
        { t: s(104), appliance: "tv on", device_id: "tv" },
      ]);
    expect(replay.happened.filter(h => h.kind === "action")).toMatchObject([{
      t: s(104), trigger: "watching tv from sofa", action: "clear cup",
      viewing: { device_id: "tv", power_on_ms: s(104), watching_ms: s(103) },
    }]);
  });
});

import { describe, expect, it } from "vitest";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { TriggerPicker, type PickLists } from "../src/brain/userfsm/pick.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import type { Evidence } from "../src/brain/keyword/triggers.js";

// 목록은 keyword 쪽(feat/keyword-vocab, src/brain/keyword/lists.ts, 12-02 장면그래프 바꾼 뒤, 팀 저장소 PR #6)에서 정한 값 일부를 검사용으로 옮겨 적은 것이다.
const lists: PickLists = {
  states: ["drinking ongoing", "drinking done", "eating ongoing", "eating done", "watching_tv ongoing", "watching_tv done", "using_phone ongoing", "using_phone done", "using_laptop ongoing", "using_laptop done", "washing_dishes ongoing", "washing_dishes done"],
  triggers: [
    { name: "sat down", rule: "{person}{sitting_on}{…} starts" },
    { name: "left seat", rule: "{person}{left_seat}{…} starts" },
    { name: "lay down on sofa", rule: "{person}{lying_on}{sofa} starts" },
    { name: "fall suspected", rule: "{person}{fallen_on}{floor} starts" },
    { name: "drinking started", rule: "" },
    { name: "drinking stopped", rule: "" },
  ],
};

/** 정해 둔 답을 차례로 돌려주는 가짜 LLM. 받은 글도 모아 둔다. */
const fakeLlm = (answers: (string | Error)[]) => {
  const seen: PamMessage[][] = [];
  return {
    seen,
    complete: async (messages: PamMessage[]) => {
      seen.push(messages);
      const a = answers.shift();
      if (a === undefined) throw new Error("답이 더 없다");
      if (a instanceof Error) throw a;
      return a;
    },
  };
};
const userText = (m: PamMessage[]) => (m[1] as { content: { text: string }[] }).content[0]!.text;
const systemText = (m: PamMessage[]) => (m[0] as { content: string }).content;
const s = (sec: number) => Date.parse("2026-12-01T21:04:00+09:00") + sec * 1000;
const say = (state: string, trigger: string, evidence?: Evidence) => JSON.stringify({ state, trigger, ...(evidence ? { evidence } : {}) });
const SAT: Evidence = { subject: "person", relation: "sitting_on", object: "sofa", change: "start" };
const LEFT: Evidence = { class: "person", attribute: "place", from: "living", to: "not_visible" };
// 판단 글(keyword 쪽 KeywordGraph): 바뀐 줄은 「시각 start·end」, 이어지는 줄은 [ongoing]
const sitting = "21:04:00 start {person}{sitting_on}{sofa}\n[ongoing] {tv_living}{screen_on}{living} since 21:03:50 (10s)";

describe("트리거 고르기", () => {
  it("지시문에 지금 상태·관찰 글·목록·기준·규칙을 넣는다. 행동 이름은 넣지 않는다", async () => {
    const llm = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(llm, lists).pick(sitting, s(2), "idle");
    const m = llm.seen[0]!;
    // [ongoing] 줄은 (N초)가 2초마다 바뀌어 (새로)를 붙이지 않는다
    expect(userText(m)).toBe("[지금 상태] idle\n[사용자 FSM] (아직 없음)\n[관찰] («(새로)»는 직전 판단 뒤에 새로 들어온 줄)\n(새로) 21:04:00 start {person}{sitting_on}{sofa}\n[ongoing] {tv_living}{screen_on}{living} since 21:03:50 (10s)");
    // 논문 판단 지시문(predictor_fsm.txt)을 옮긴 칸들
    for (const head of ["# 환경", "# 입력", "# 할 일 1: 지금 상태 고르기", "# 할 일 2: 트리거 고르기", "# 기억은 참고", "# 답"]) expect(systemText(m)).toContain(head);
    expect(systemText(m)).toContain('{"observation": "<한 문장>", "reasoning": "<한 문장>", "state":');
    // 근거(evidence): 관계의 시작·끝 또는 속성 값의 바뀜을 판단 글 낱말 그대로
    expect(systemText(m)).toContain("# 할 일 3: 근거 적기");
    expect(systemText(m)).toContain('{"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}');
    expect(systemText(m)).toContain('{"class": "person", "attribute": "place", "from": "living", "to": "not_visible"}');
    expect(systemText(m)).toContain('"evidence": <근거 또는 null>}');
    expect(systemText(m)).toContain("사람이 보이고 무슨 활동인지 관찰로 분명하면 «unknown»이라고 하지 말고");
    // 12-02 장면그래프: 사람 줄은 방만, 물건 줄은 상태와 방, 자세·마심은 관계 줄. 활동 이름이 없다, 내용물 모름은 비었다는 뜻이 아니다
    expect(systemText(m)).toContain("사람 줄 {person}{방}");
    expect(systemText(m)).toContain("물건 줄 {물건}{상태}{방}");
    expect(systemText(m)).toContain("관계 줄 {person}{관계}{대상}");
    expect(systemText(m)).toContain("sitting_on(그 위에 앉음)");
    expect(systemText(m)).toContain("drinking_from(그것으로 마심)");
    // 바꾸기 전 줄 모양(가구 위·싱크대 안·사람 자세 상태)은 설명하지 않는다
    for (const old of ["on_*", "in_sink", "at_*", "fall_suspected", "{person}{sitting}"]) expect(systemText(m)).not.toContain(old);
    expect(systemText(m)).toContain("contents_unknown(안쪽이 안 보여 내용물을 모름. 비었다는 뜻이 아니다)");
    expect(systemText(m)).toContain("관찰에는 활동 이름이 없으니");
    // 기준이 빈 트리거는 빈 괄호 없이 이름만
    expect(systemText(m).split("\n")).toContain("  · drinking started");
    expect(systemText(m)).not.toContain("drinking started ()");
    expect(systemText(m)).toContain("eating ongoing");
    expect(systemText(m)).toContain("  · sat down ({person}{sitting_on}{…} starts)");
    expect(systemText(m)).toContain("그 줄이 없으면 «seat out of view»을 고르지 않는다");
    expect(systemText(m)).toContain("그 밖에는 «(새로)»가 붙은 줄에 나온 변화만 트리거로 고른다");
    expect(systemText(m)).not.toContain("clear cup");
  });

  it("영어판 지시문: 같은 칸을 영어로 쓰고, 새 줄 표시는 (new)다", async () => {
    const llm = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(llm, lists, { lang: "en" }).pick(sitting, s(2), "idle");
    const m = llm.seen[0]!;
    expect(userText(m)).toBe("[Current state] idle\n[User FSM] (none yet)\n[Observation] (\"(new)\" marks lines that arrived after your previous judgment)\n(new) 21:04:00 start {person}{sitting_on}{sofa}\n[ongoing] {tv_living}{screen_on}{living} since 21:03:50 (10s)");
    for (const head of ["# Environment", "# Inputs", "# Task 1: pick the current state", "# Task 2: pick the trigger", "# Memory is a reference", "# Answer"]) expect(systemText(m)).toContain(head);
    expect(systemText(m)).toContain("contents_unknown (the inside cannot be seen, so the contents are unknown; it does NOT mean empty)");
    expect(systemText(m)).toContain("# Task 3: write the evidence");
    expect(systemText(m)).toContain('{"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}');
    expect(systemText(m)).toContain('"evidence": <evidence or null>}');
    expect(systemText(m)).toContain("  · sat down ({person}{sitting_on}{…} starts)");
    // 한국어는 들은 말 줄 모양(「사람이 말함」)에만 남는다
    expect(systemText(m).replace("사람이 말함: 「…」", "")).not.toMatch(/[가-힣]/u);
    expect(systemText(m)).not.toContain("clear cup");
  });

  it("직전에 성공한 판단의 글에 없던 start·end 줄에만 (새로)를 붙인다. 시각이 앞이어도 늦게 들어온 줄은 새로다. 실패한 판단은 세지 않는다", async () => {
    const llm = fakeLlm([say("drinking ongoing", "none"), new Error("시간 초과"), say("unknown", "none")]);
    const p = new TriggerPicker(llm, lists);
    const t1 = "15:24:32 end {person}{standing_at}{table}\n15:24:32 start {person}{left_seat}{kitchen}\n[ongoing] {person}{left_seat}{kitchen} since 15:24:32 (5s)";
    const t2 = "15:24:32 end {person}{standing_at}{table}\n15:24:32 start {person}{left_seat}{kitchen}\n15:24:34 start {cup_4}{empty}{kitchen}\n[ongoing] {person}{left_seat}{kitchen} since 15:24:32 (7s)";
    await p.pick(t1, s(37), "drinking ongoing");
    await p.pick(t2, s(39), "drinking ongoing");
    await p.pick(t2, s(41), "drinking ongoing");
    const expected = "15:24:32 end {person}{standing_at}{table}\n15:24:32 start {person}{left_seat}{kitchen}\n(새로) 15:24:34 start {cup_4}{empty}{kitchen}\n[ongoing] {person}{left_seat}{kitchen} since 15:24:32 (7s)";
    expect(userText(llm.seen[1]!)).toContain(expected);
    expect(userText(llm.seen[2]!)).toContain(expected);
  });

  it("오늘 쓰는 사용자 FSM을 참고로 넣는다(상태마다 한 줄)", async () => {
    const llm = fakeLlm([say("drinking ongoing", "none"), say("drinking ongoing", "none")]);
    const fsm: UserFsm = { states: [
      { id: "drinking ongoing", timerSec: 30, next: [{ on: ["left seat"], action: "Start_Timer", to: "drinking ongoing" }, { on: ["Timeout"], action: "clear cup", to: "drinking done" }] },
      { id: "drinking done", next: [] },
    ] };
    await new TriggerPicker(llm, lists).pick(sitting, s(2), "drinking ongoing", fsm);
    expect(userText(llm.seen[0]!)).toContain("[사용자 FSM] \n- drinking ongoing (타이머 30초): left seat / Start_Timer → drinking ongoing; Timeout / clear cup → drinking done\n- drinking done: (화살표 없음)\n[관찰]");
    await new TriggerPicker(llm, lists, { lang: "en" }).pick(sitting, s(2), "drinking ongoing", fsm);
    expect(userText(llm.seen[1]!)).toContain("[User FSM] \n- drinking ongoing (timer 30s): left seat / Start_Timer → drinking ongoing; Timeout / clear cup → drinking done\n- drinking done: (no arrows)\n[Observation]");
  });

  it("관찰·까닭 칸이 붙은 답도 받는다", async () => {
    const p = new TriggerPicker(fakeLlm(['{"observation": "사람이 소파에 앉아 TV를 본다", "reasoning": "새 줄에 앉아 있음", "state": "watching_tv ongoing", "trigger": "sat down", "evidence": {"subject": "person", "relation": "sitting_on", "object": "sofa", "change": "start"}}']), lists);
    expect(await p.pick(sitting, s(0), "idle")).toMatchObject({ result: { t: s(0), trigger: "sat down", state: "watching_tv ongoing", evidence: SAT }, rejected: [] });
  });

  it("근거가 고른 Trigger 정의와 맞고 판단 글에 그 변화 줄이 있어야 받는다. 아니면 none으로 바꾸고 까닭을 남긴다", async () => {
    const lie: Evidence = { subject: "person", relation: "lying_on", object: "sofa", change: "start" };
    const p = new TriggerPicker(fakeLlm([
      say("unknown", "sat down", SAT), say("unknown", "sat down", lie), say("unknown", "sat down"), say("unknown", "lay down on sofa", lie),
      say("unknown", "left seat", LEFT), say("unknown", "asked for water"),
    ]), { ...lists, triggers: [...lists.triggers, { name: "asked for water", rule: "asks for water" }] });
    // 맞는 근거
    expect((await p.pick(sitting, s(0), "idle")).result).toEqual({ t: s(0), trigger: "sat down", evidence: SAT });
    // 정의와 다른 근거(앉음에 누움 관계)
    expect(await p.pick("21:04:02 start {person}{lying_on}{sofa}", s(2), "idle"))
      .toMatchObject({ result: { t: s(2), trigger: "none" }, rejected: [`«sat down»의 근거가 정의({person}{sitting_on}{<furniture>} starts)와 다르다: ${JSON.stringify(lie)}`] });
    // 근거 없음
    expect(await p.pick(sitting, s(4), "idle")).toMatchObject({ result: { t: s(4), trigger: "none" }, rejected: ["«sat down»의 근거가 관계 꼴이 아니다: null"] });
    // 판단 글에 없는 줄: 앉으려고 몸을 숙인 것을 누움으로 본 일(12-02)
    expect(await p.pick("21:04:06 start {person}{lying_on}{floor}", s(6), "idle"))
      .toMatchObject({ result: { t: s(6), trigger: "none" }, rejected: ["판단 글에 «start {person}{lying_on}{sofa}» 줄이 없는데 고른 «lay down on sofa»"] });
    // 자리 떠남 = 사람.장소 → 안 보임
    expect((await p.pick("21:04:08 end {person}{living}\n21:04:08 start {person}{not_visible}", s(8), "idle")).result).toEqual({ t: s(8), trigger: "left seat", evidence: LEFT });
    // 말 Trigger는 근거 없이 받는다
    expect(await p.pick("21:04:10 사람이 말함: 「물 좀」", s(10), "idle")).toMatchObject({ result: { t: s(10), trigger: "asked for water" }, rejected: [] });
  });

  it("자리 안 보임은 {person}{seat_out_of_view} 줄이 있을 때만 받는다", async () => {
    const p = new TriggerPicker(fakeLlm([say("unknown", "seat out of view"), say("unknown", "seat out of view")]), lists);
    expect(await p.pick("[ongoing] {person}{left_seat}{living} since 15:24:32 (3s)", s(0), "drinking ongoing"))
      .toMatchObject({ result: { t: s(0), trigger: "none" }, rejected: ["«{person}{seat_out_of_view}» 줄이 없는데 고른 «seat out of view»"] });
    expect((await p.pick("[ongoing] {person}{seat_out_of_view}{living} since 15:24:32 (3s)", s(2), "drinking ongoing")).result).toEqual({ t: s(2), trigger: "seat out of view" });
  });

  it("목록 밖 답·JSON 아닌 답·LLM 실패는 상태 unknown, 트리거 none으로 바꾸고 까닭을 남긴다", async () => {
    const llm = fakeLlm([say("reading ongoing", "춤춤"), "잘 모르겠어요", new Error("시간 초과")]);
    const p = new TriggerPicker(llm, lists);
    expect(await p.pick("", s(0), "idle")).toEqual({ result: { t: s(0), trigger: "none" }, raw: say("reading ongoing", "춤춤"), rejected: ["목록에 없는 상태: reading ongoing", "목록에 없는 트리거: 춤춤"] });
    expect((await p.pick("", s(2), "idle")).rejected).toEqual(["답이 JSON이 아니다"]);
    expect(await p.pick("", s(4), "idle")).toEqual({ result: { t: s(4), trigger: "none" }, raw: null, rejected: ["LLM 실패: 시간 초과"] });
  });

  it("답이 run.ts까지 가서 상태를 맞추고, 자리 떠남으로 타이머를 켜고, 자리 안 보임으로 멈춘다", async () => {
    const fsm: UserFsm = { states: [
      { id: "watching_tv ongoing", timerSec: 10, next: [{ on: ["left seat"], action: "Start_Timer", to: "watching_tv ongoing" }, { on: ["Timeout"], action: "turn off tv", to: "watching_tv done" }] },
      { id: "watching_tv done", next: [] },
    ] };
    const r = new UserFsmRunner(fsm);
    const p = new TriggerPicker(fakeLlm([
      say("watching_tv ongoing", "sat down", SAT), say("watching_tv ongoing", "none"), say("unknown", "left seat", LEFT), say("unknown", "seat out of view"), say("unknown", "none"),
    ]), lists);
    const outOfView = "[ongoing] {person}{seat_out_of_view}{living} since 21:04:06 (0s)";
    const left = "21:04:04 end {person}{living}\n21:04:04 start {person}{not_visible}";
    const step = async (sec: number, text = sitting) => r.camera((await p.pick(text, s(sec), r.state)).result);
    await step(0);
    expect(await step(2)).toEqual([{ t: s(2), kind: "align", trigger: "align", from: "idle", to: "watching_tv ongoing" }]);
    expect(await step(4, left)).toEqual([{ t: s(4), kind: "timer_start", trigger: "left seat" }]);
    expect(await step(6, outOfView)).toEqual([]);
    // 0:06~0:16은 멈춰 있었으니 0:16에 다시 세면 남은 8초 → 0:24에 끝난다
    expect(await step(16, outOfView)).toEqual([]);
    expect(r.camera({ t: s(24), trigger: "none" })).toEqual([
      { t: s(24), kind: "action", trigger: "Timeout", action: "turn off tv" },
      { t: s(24), kind: "move", trigger: "Timeout", from: "watching_tv ongoing", to: "watching_tv done" },
    ]);
  });
});

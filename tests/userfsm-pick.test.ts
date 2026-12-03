import { describe, expect, it } from "vitest";
import type { LlmMessage } from "../src/brain/llm/index.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { TriggerPicker, type PickLists } from "../src/brain/userfsm/pick.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import type { Evidence } from "../src/brain/keyword/triggers.js";

// 목록은 keyword 쪽(feat/keyword-vocab, src/brain/keyword/lists.ts, 12-02 장면그래프 바꾼 뒤, 팀 저장소 PR #6)에서 정한 값 일부를 검사용으로 옮겨 적은 것이다.
const lists: PickLists = {
  states: ["drinking ongoing", "drinking done", "eating ongoing", "eating done", "watching_tv ongoing", "watching_tv done", "using_phone ongoing", "using_phone done", "using_laptop ongoing", "using_laptop done", "washing_dishes ongoing", "washing_dishes done"],
  triggers: [
    { name: "sat down(sofa)", rule: "{person}{sitting_on}{sofa} starts" },
    { name: "left seat(sofa)", rule: "{person}{sitting_on}{sofa} ends" },
    { name: "person disappeared", rule: "{person}{not_visible} starts" },
    { name: "lay down on sofa", rule: "{person}{lying_on}{sofa} starts" },
    { name: "drinking started", rule: "" },
    { name: "drinking stopped", rule: "" },
  ],
};

/** 정해 둔 답을 차례로 돌려주는 가짜 LLM. 받은 글도 모아 둔다. */
const fakeLlm = (answers: (string | Error)[]) => {
  const seen: LlmMessage[][] = [];
  return {
    seen,
    complete: async (messages: LlmMessage[]) => {
      seen.push(messages);
      const a = answers.shift();
      if (a === undefined) throw new Error("답이 더 없다");
      if (a instanceof Error) throw a;
      return a;
    },
  };
};
const userText = (m: LlmMessage[]) => (m[1] as { content: { text: string }[] }).content[0]!.text;
const systemText = (m: LlmMessage[]) => (m[0] as { content: string }).content;
const s = (sec: number) => Date.parse("2026-12-01T21:04:00+09:00") + sec * 1000;
const say = (state: string, trigger: string, evidence?: Evidence) => JSON.stringify({ state, trigger, ...(evidence ? { evidence } : {}) });
const SAT: Evidence = { subject: "person", relation: "sitting_on", object: "sofa", change: "start" };
const GONE: Evidence = { class: "person", attribute: "place", from: "living", to: "not_visible" };
const STOOD: Evidence = { subject: "person", relation: "sitting_on", object: "sofa", change: "end" };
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
    // 목록 답(명세 2026-12-03 7): 상태를 가릴 수 있는 활동은 빼지 말고 답하고, done 예시는 [지금 상태]의 활동에만 쓴다(최종 검토: 꺼진 활동의 done을 계속 답함)
    expect(systemText(m)).toContain("사람이 보이고 어떤 활동의 상태가 관찰로 분명하면 그 활동을 빼지 말고 그 상태를 답한다.");
    expect(systemText(m)).toContain("안 보이던 동안 없어진 줄(«end <줄>»)도 본다: 예를 들어 [지금 상태]에 drinking ongoing이 있는데 컵이 없어졌으면 drinking done이다.");
    expect(systemText(m)).toContain("reasoning: 활동마다 상태와 트리거를 고른 까닭을 한 문장으로(어느 줄 때문인지).");
    // B 장면그래프(슬라이드 v7): 사람 줄은 방 또는 안 보임, 물건 줄은 내용물·비전 상태와 방, 자세·들기·입에 댐·놓인 곳은 관계 줄. 활동 이름이 없다
    expect(systemText(m)).toContain("사람 줄 {person}{방}");
    expect(systemText(m)).toContain("사람이 안 보이면 {person}{not_visible}");
    expect(systemText(m)).toContain("물건 줄 {물건}{값}{방}");
    expect(systemText(m)).toContain("관계 줄 {주어}{관계}{대상}");
    expect(systemText(m)).toContain("sitting_on(그 위에 앉음)");
    expect(systemText(m)).toContain("mouth_on(그 가장자리가 입술에 닿음)");
    expect(systemText(m)).toContain("inside(그 안에 있음, 예: {cup_2}{inside}{sink})");
    // 온톨로지에 없는 줄·답(자리 안 보임, 마심·따름 관계)은 설명하지 않는다
    for (const gone of ["seat out of view", "seat_out_of_view", "left_seat", "drinking_from", "pouring_into", "fallen_on"]) expect(systemText(m)).not.toContain(gone);
    // 바꾸기 전 줄 모양(가구 위·싱크대 안·사람 자세 상태)은 설명하지 않는다
    for (const old of ["on_*", "in_sink", "at_*", "fall_suspected", "{person}{sitting}"]) expect(systemText(m)).not.toContain(old);
    expect(systemText(m)).toContain("contents_unknown(안쪽이 안 보여 내용물을 모름. 비었다는 뜻이 아니다)");
    expect(systemText(m)).toContain("관찰에는 활동 이름이 없으니");
    // 기준이 빈 트리거는 빈 괄호 없이 이름만
    expect(systemText(m).split("\n")).toContain("  · drinking started");
    expect(systemText(m)).not.toContain("drinking started ()");
    expect(systemText(m)).toContain("eating ongoing");
    expect(systemText(m)).toContain("  · sat down(sofa) ({person}{sitting_on}{sofa} starts)");
    expect(systemText(m)).toContain("그 밖에는 «(새로)»가 붙은 줄에 나온 변화만 트리거로 고른다");
    // 실제 03: 마지막 사진에 컵을 놓음(holding 끝)과 컵이 싱크대 안(inside 시작)이 함께 새로 나왔고, 컵을 내려놓음을 골라 싱크대에 넣음은 판단받지 못했다
    expect(systemText(m)).toContain("사람이 물건을 놓는 것과 그 물건이 간 곳이 같은 때 함께 보이면(holding 끝과 inside·placed_on 시작) 간 곳을 고른다.");
    // 실제 03: 싱크대 앞에 선 것만으로 설거지 중이라 했고, 한 모금 사이 컵을 내려놓자 음수 끝이라 해서 밤이 설거지 상태와 음수 끝의 자리 떠남 화살표를 만들었다
    expect(systemText(m)).toContain("사람이 선 곳(standing_at)은 거기서 무엇을 하는지 보여 주지 않는다: 싱크대 앞에 서 있다고 설거지하는 것은 아니다.");
    expect(systemText(m)).toContain("활동은 그 안의 짧은 멈춤에도 이어진다: 한 모금 사이에 컵을 내려놓고 자리에 그대로 있으면 아직 마시는 중이다. 다른 활동을 시작해도 앞 활동은 done이 될 때까지 이어진다.");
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
    expect(systemText(m)).toContain("  · sat down(sofa) ({person}{sitting_on}{sofa} starts)");
    expect(systemText(m)).toContain("When the person lets go of an object and the same moment shows where it went (holding ends and inside or placed_on starts), pick where it went.");
    expect(systemText(m)).toContain("Where the person stands (standing_at) does not show what they do there: standing at the sink is not washing dishes.");
    expect(systemText(m)).toContain("An activity goes on through short pauses within it: putting the cup down between sips while staying in the seat is still drinking. Starting another activity does not end it; it goes on until it is done.");
    expect(systemText(m)).toContain("If the person is visible and the observation shows an activity's state clearly, answer that state rather than leaving the activity out.");
    expect(systemText(m)).toContain("Also read the lines that ended while the person was away (\"end <line>\"): e.g. if drinking ongoing is in [Current state] and the cup is gone, drinking done.");
    expect(systemText(m)).toContain("reasoning: one sentence on why you picked the state of each activity and the trigger (which lines).");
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
      { id: "drinking ongoing", timerSec: 30, next: [{ on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" }, { on: ["Timeout"], action: "clear cup", to: "drinking done" }] },
      { id: "drinking done", next: [] },
    ] };
    await new TriggerPicker(llm, lists).pick(sitting, s(2), "drinking ongoing", fsm);
    expect(userText(llm.seen[0]!)).toContain("[사용자 FSM] \n- drinking ongoing (타이머 30초): left seat(chair) / Start_Timer → drinking ongoing; Timeout / clear cup → drinking done\n- drinking done: (화살표 없음)\n[관찰]");
    await new TriggerPicker(llm, lists, { lang: "en" }).pick(sitting, s(2), "drinking ongoing", fsm);
    expect(userText(llm.seen[1]!)).toContain("[User FSM] \n- drinking ongoing (timer 30s): left seat(chair) / Start_Timer → drinking ongoing; Timeout / clear cup → drinking done\n- drinking done: (no arrows)\n[Observation]");
  });

  it("관찰·까닭 칸이 붙은 답도 받는다", async () => {
    const p = new TriggerPicker(fakeLlm(['{"observation": "사람이 소파에 앉아 TV를 본다", "reasoning": "새 줄에 앉아 있음", "state": "watching_tv ongoing", "trigger": "sat down(sofa)", "evidence": {"subject": "person", "relation": "sitting_on", "object": "sofa", "change": "start"}}']), lists);
    expect(await p.pick(sitting, s(0), "idle")).toMatchObject({ result: { t: s(0), trigger: "sat down(sofa)", state: "watching_tv ongoing", evidence: SAT }, rejected: [] });
  });

  it("근거가 고른 Trigger 정의와 맞고 판단 글에 그 변화 줄이 있어야 받는다. 아니면 LLM Trigger는 버리고 까닭을 남긴다(코드가 찾은 변화는 낸다)", async () => {
    const lie: Evidence = { subject: "person", relation: "lying_on", object: "sofa", change: "start" };
    const p = new TriggerPicker(fakeLlm([
      say("unknown", "sat down(sofa)", SAT), say("unknown", "sat down(sofa)", lie), say("unknown", "sat down(sofa)"), say("unknown", "lay down on sofa", lie),
      say("unknown", "person disappeared", GONE), say("unknown", "asked for water"),
    ]), { ...lists, triggers: [...lists.triggers, { name: "asked for water", rule: "asks for water" }] });
    // 맞는 근거
    expect((await p.pick(sitting, s(0), "idle")).result).toEqual({ t: s(0), trigger: "sat down(sofa)", evidence: SAT });
    // 정의와 다른 근거(앉음에 누움 관계): LLM Trigger는 버리고, 판단 글의 누움 줄로 코드가 소파에 누움을 낸다
    expect(await p.pick("21:04:02 start {person}{lying_on}{sofa}", s(2), "idle"))
      .toMatchObject({ result: { t: s(2), trigger: "lay down on sofa", evidence: lie }, rejected: [`«sat down(sofa)»의 근거가 정의({person}{sitting_on}{sofa} starts)와 다르다: ${JSON.stringify(lie)}`] });
    // 근거 없음
    expect(await p.pick("[ongoing] {person}{sitting_on}{sofa} since 21:04:00 (4s)", s(4), "idle")).toMatchObject({ result: { t: s(4), trigger: "none" }, rejected: ["«sat down(sofa)»의 근거가 관계 꼴이 아니다: null"] });
    // 판단 글에 없는 줄: 앉으려고 몸을 숙인 것을 누움으로 본 일(12-02)
    expect(await p.pick("21:04:06 start {person}{lying_on}{floor}", s(6), "idle"))
      .toMatchObject({ result: { t: s(6), trigger: "none" }, rejected: ["판단 글에 «start {person}{lying_on}{sofa}» 줄이 없는데 고른 «lay down on sofa»"] });
    // 사람 사라짐 = 사람.장소 → 안 보임
    expect((await p.pick("21:04:08 end {person}{living}\n21:04:08 start {person}{not_visible}", s(8), "idle")).result).toEqual({ t: s(8), trigger: "person disappeared", evidence: GONE });
    // 말 Trigger는 근거 없이 받는다
    expect(await p.pick("21:04:10 사람이 말함: 「물 좀」", s(10), "idle")).toMatchObject({ result: { t: s(10), trigger: "asked for water" }, rejected: [] });
  });

  it("자리 안 보임(seat out of view)은 고를 수 있는 답이 아니다", async () => {
    const p = new TriggerPicker(fakeLlm([say("unknown", "seat out of view")]), lists);
    expect(await p.pick("[ongoing] {person}{not_visible} since 15:24:32 (3s)", s(0), "drinking ongoing"))
      .toMatchObject({ result: { t: s(0), trigger: "none" }, rejected: ["목록에 없는 트리거: seat out of view"] });
  });

  it("목록 밖 답·JSON 아닌 답·LLM 실패는 상태 unknown, 트리거 none으로 바꾸고 까닭을 남긴다", async () => {
    const llm = fakeLlm([say("reading ongoing", "춤춤"), "잘 모르겠어요", new Error("시간 초과")]);
    const p = new TriggerPicker(llm, lists);
    expect(await p.pick("", s(0), "idle")).toEqual({ result: { t: s(0), trigger: "none" }, raw: say("reading ongoing", "춤춤"), rejected: ["목록에 없는 상태: reading ongoing", "목록에 없는 트리거: 춤춤"] });
    expect((await p.pick("", s(2), "idle")).rejected).toEqual(["답이 JSON이 아니다"]);
    expect(await p.pick("", s(4), "idle")).toEqual({ result: { t: s(4), trigger: "none" }, raw: null, rejected: ["LLM 실패: 시간 초과"] });
  });

  it("답이 run.ts까지 가서 상태를 맞추고, 자리 떠남(소파)으로 타이머를 켠다", async () => {
    const fsm: UserFsm = { states: [
      { id: "watching_tv ongoing", timerSec: 10, next: [{ on: ["left seat(sofa)"], action: "Start_Timer", to: "watching_tv ongoing" }, { on: ["Timeout"], action: "turn off tv", to: "watching_tv done" }] },
      { id: "watching_tv done", next: [] },
    ] };
    const r = new UserFsmRunner(fsm);
    const p = new TriggerPicker(fakeLlm([
      say("watching_tv ongoing", "sat down(sofa)", SAT), say("watching_tv ongoing", "none"), say("unknown", "left seat(sofa)", STOOD),
    ]), lists);
    const left = "21:04:04 end {person}{sitting_on}{sofa}\n21:04:04 start {person}{standing_at}{sofa}";
    const step = async (sec: number, text = sitting) => r.camera((await p.pick(text, s(sec), r.state)).result);
    await step(0);
    expect(await step(2)).toEqual([{ t: s(2), kind: "align", trigger: "align", from: "idle", to: "watching_tv ongoing" }]);
    expect(await step(4, left)).toEqual([{ t: s(4), kind: "timer_start", trigger: "left seat(sofa)" }]);
    expect(r.camera({ t: s(14), trigger: "none" })).toEqual([
      { t: s(14), kind: "action", trigger: "Timeout", action: "turn off tv" },
      { t: s(14), kind: "move", trigger: "Timeout", from: "watching_tv ongoing", to: "watching_tv done" },
    ]);
  });
});

describe("카메라 Trigger의 시각은 그 변화가 난 시각이다(판단 글 줄 시각)", () => {
  // 판단은 한 번에 하나라 변화가 적힌 사진보다 늦은 사진에서 고를 수 있다. FSM 시각(타이머 시작 · Timeout · Stop_Timer 차례)은 변화가 난 시각으로 센다
  const leftChair = "21:04:00 end {person}{sitting_on}{chair}";
  const LEFT_CHAIR: Evidence = { subject: "person", relation: "sitting_on", object: "chair", change: "end" };
  const chairLists: PickLists = { states: ["drinking ongoing", "drinking done"], triggers: [{ name: "left seat(chair)", rule: "{person}{sitting_on}{chair} ends" }] };
  const timerFsm: UserFsm = { states: [
    { id: "drinking ongoing", timerSec: 16, next: [{ on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" }, { on: ["Timeout"], action: "clear cup", to: "drinking done" }] },
    { id: "drinking done", next: [] },
  ] };

  it("판단 글 시간대를 알면, 2.4초 뒤 사진에서 고른 자리 떠남의 시각은 줄 시각(21:04:00)이고 타이머도 그때부터 센다", async () => {
    const p = new TriggerPicker(fakeLlm([say("drinking ongoing", "left seat(chair)", LEFT_CHAIR)]), chairLists, { offsetMinutes: 540 });
    const { result } = await p.pick(leftChair, s(2.4), "drinking ongoing", timerFsm);
    expect(result).toMatchObject({ t: s(0), trigger: "left seat(chair)" });
    const r = new UserFsmRunner(timerFsm);
    r.state = "drinking ongoing";
    expect(r.camera(result)).toEqual([{ t: s(0), kind: "timer_start", trigger: "left seat(chair)" }]);
    expect(r.timerEnd()).toBe(s(16));
  });

  it("줄 시각이 사진 시각보다 늦으면(실제 04-4 33.6초: 하루 전 시각이 됐다) 사진 시각이고, 앞서 고른 변화보다 이른 줄(실제 04-4 34.7초에 고른 29.6초 줄)은 앞 변화 시각이다", async () => {
    const lists2: PickLists = { states: ["drinking ongoing", "drinking done"], triggers: [
      { name: "left seat(chair)", rule: "{person}{sitting_on}{chair} ends" }, { name: "sat down(chair)", rule: "{person}{sitting_on}{chair} starts" }] };
    const SAT_CHAIR: Evidence = { subject: "person", relation: "sitting_on", object: "chair", change: "start" };
    const p = new TriggerPicker(fakeLlm([say("drinking ongoing", "left seat(chair)", LEFT_CHAIR), say("drinking ongoing", "sat down(chair)", SAT_CHAIR)]), lists2, { offsetMinutes: 540 });
    expect((await p.pick("21:04:03 end {person}{sitting_on}{chair}", s(2.4), "drinking ongoing")).result).toMatchObject({ t: s(2.4), trigger: "left seat(chair)" });
    expect((await p.pick("21:04:01 start {person}{sitting_on}{chair}", s(4.4), "drinking ongoing")).result).toMatchObject({ t: s(2.4), trigger: "sat down(chair)" });
  });

  it("LLM이 없음이라 해도 코드가 낸 변화의 시각은 줄 시각이고, 변화가 없으면 사진 시각이다", async () => {
    const p = new TriggerPicker(fakeLlm([say("drinking ongoing", "none"), say("drinking ongoing", "none")]), chairLists, { offsetMinutes: 540 });
    expect((await p.pick(leftChair, s(3.1), "drinking ongoing")).result).toMatchObject({ t: s(0), trigger: "left seat(chair)" });
    expect((await p.pick(leftChair, s(5), "drinking ongoing")).result).toEqual({ t: s(5), trigger: "none", state: "drinking ongoing" });
  });
});

describe("활동마다 상태 답(명세 6·7·9)", () => {
  it("지시문: [지금 상태]에 켜진 상태들을 적고, 활동마다 목록으로 답하라 하고, done 뜻과 다시 보일 때를 적는다(한국어판·영어판)", async () => {
    const ko = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(ko, lists).pick(sitting, s(2), ["drinking ongoing", "watching_tv ongoing"]);
    expect(userText(ko.seen[0]!).split("\n")[0]).toBe("[지금 상태] drinking ongoing, watching_tv ongoing");
    expect(systemText(ko.seen[0]!)).toContain("- 「<활동> done」: 그 활동이 남긴 것이 정리됨(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤.");
    expect(systemText(ko.seen[0]!)).toContain("- 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped만으로 drinking done이라 하지 않는다).");
    expect(systemText(ko.seen[0]!)).toContain("- 사람이 다시 보이면 지금 보이는 대로 활동마다 다시 답한다.");
    expect(systemText(ko.seen[0]!)).toContain('"state": ["<활동마다 상태 하나>", "..."]');
    const en = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(en, lists, { lang: "en" }).pick(sitting, s(2), ["drinking ongoing", "watching_tv ongoing"]);
    expect(userText(en.seen[0]!).split("\n")[0]).toBe("[Current state] drinking ongoing, watching_tv ongoing");
    expect(systemText(en.seen[0]!)).toContain("- \"<activity> done\": what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared).");
    expect(systemText(en.seen[0]!)).toContain('"state": ["<one state per activity>", "..."]');
  });

  it("답의 state가 목록이면 활동마다 받는다: 둘 이상은 states, 하나는 state, 빈 목록은 상태 없음. 목록 밖·같은 활동의 둘째는 버리고 unknown은 뺀다", async () => {
    const ans = (state: unknown) => JSON.stringify({ state, trigger: "none" });
    const p = new TriggerPicker(fakeLlm([
      ans(["drinking done", "watching_tv ongoing"]), ans(["drinking ongoing"]), ans([]),
      ans(["reading ongoing", "drinking ongoing", "drinking done", "unknown"]),
    ]), lists);
    expect(await p.pick("", s(0), "idle")).toEqual({ result: { t: s(0), trigger: "none", states: ["drinking done", "watching_tv ongoing"] }, raw: ans(["drinking done", "watching_tv ongoing"]), rejected: [] });
    expect((await p.pick("", s(2), "idle")).result).toEqual({ t: s(2), trigger: "none", state: "drinking ongoing" });
    const empty = await p.pick("", s(4), "idle");
    expect(empty.result).toEqual({ t: s(4), trigger: "none" });
    expect(empty.rejected).toEqual([]);
    const mixed = await p.pick("", s(6), "idle");
    expect(mixed.result).toEqual({ t: s(6), trigger: "none", state: "drinking ongoing" });
    expect(mixed.rejected).toEqual(["목록에 없는 상태: reading ongoing", "한 활동에 상태가 둘: drinking done"]);
  });
});

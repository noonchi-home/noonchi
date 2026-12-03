import { describe, expect, it } from "vitest";
import type { Generation, PamMessage } from "../src/brain/pam/prompt.js";
import type { Lists, UserFsm } from "../src/brain/userfsm/fsm.js";
import { buildFsm, dayLines, happenedLines, nightMessages, parseFsm } from "../src/brain/userfsm/night.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";

const lists: Lists = {
  states: ["drinking ongoing", "drinking done", "watching_tv ongoing", "watching_tv done"],
  signals: ["자리 떠남–소파", "컵으로 마심", "tv on", "소파에 앉음"],
  actions: ["clear cup", "turn on tv", "turn off tv"],
};
const good: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 10, next: [
    { on: ["자리 떠남–소파"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["컵으로 마심"], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
  ] },
  { id: "drinking done", next: [{ on: ["컵으로 마심"], to: "drinking ongoing" }] },
] };
const s = (sec: number) => Date.parse("2026-12-01T21:00:00+09:00") + sec * 1000;

const fakeLlm = (answers: (string | Error)[]) => {
  const seen: PamMessage[][] = [];
  const generations: Generation[] = [];
  return {
    seen, generations,
    complete: async (messages: PamMessage[], generation: Generation) => {
      seen.push(messages.map((m) => ({ ...m })) as PamMessage[]);
      generations.push(generation);
      const a = answers.shift();
      if (a === undefined) throw new Error("답이 더 없다");
      if (a instanceof Error) throw a;
      return a;
    },
  };
};
const texts = (m: PamMessage[]) => m.map((x) => (typeof x.content === "string" ? x.content : x.content.map((c) => c.text).join("\n"))).join("\n");

// 첫날: 빈 FSM이라 관찰만 하고, 그 기록으로 밤에 만든다
const firstDay = () => {
  const r = new UserFsmRunner({ states: [] });
  const day = [
    { t: s(0), trigger: "컵으로 마심", state: "drinking ongoing" },
    { t: s(2), trigger: "none", state: "drinking ongoing" },
    { t: s(4), trigger: "none", state: "drinking ongoing" },
    { t: s(6), trigger: "자리 떠남–소파" },
    { t: s(8), trigger: "none" },
  ];
  const happened = day.flatMap((d) => r.camera(d));
  return { day, happened, previous: { states: [] }, lists };
};

describe("밤에 FSM 만들기", () => {
  it("낮 기록은 바뀐 줄만 남기고, 로봇 기록은 넘어감을 뺀다", () => {
    const { day, happened } = firstDay();
    expect(dayLines(day)).toEqual([
      "21:00:00 | 상태 drinking ongoing | 트리거 컵으로 마심",
      "21:00:06 | 상태 unknown | 트리거 자리 떠남–소파",
    ]);
    expect(happenedLines(happened)).toContain("21:00:02 | drinking ongoing: FSM에 없는 상태라 옮기지 않음");
    expect(happenedLines(happened)).toContain("21:00:06 | idle에서 자리 떠남–소파: 탈 화살표가 없어 무시");
  });

  it("지시문에 규칙 9개·목록·만드는 법·첫날 표시·오늘 기록을 넣는다. 행동 설명은 넣지 않는다", () => {
    const m = texts(nightMessages(firstDay()));
    expect(m).toContain("1. 상태는 이 목록에서만 고르고");
    expect(m).toContain("9. 화살표가 가는 상태는 이 FSM 안에 있는 상태여야 한다.");
    expect(m).toContain("clear cup, turn on tv, turn off tv");
    expect(m).toContain("(없음, 오늘이 첫날)");
    expect(m).toContain("21:00:00 | 상태 drinking ongoing | 트리거 컵으로 마심");
    expect(m).not.toContain("싱크대");
    expect(m).not.toContain("자리를 비운 뒤");
  });

  it("첫날은 만드는 법, 둘째 날부터는 고치는 법을 준다. 둘 다 사람이 하지 않은 도움을 지어내지 말라고 한다(논문 반성 지시문을 옮김)", () => {
    const build = texts(nightMessages(firstDay()));
    expect(build).toContain("# 만드는 법");
    expect(build).not.toContain("# 고치는 법");
    expect(build).toContain("사용자 FSM을 처음부터 만든다");
    const update = texts(nightMessages({ ...firstDay(), previous: good }));
    expect(update).toContain("# 고치는 법");
    expect(update).not.toContain("# 만드는 법");
    expect(update).toContain("상태나 화살표는 분명히 틀렸을 때만 지운다");
    // 논문의 «적게보다 많이 쪽» 줄은 뺐다(2026-12-01 사용자 결정: 고치는 밤마다 사람이 하지 않은 도움을 지어냄)
    expect(update).toContain("더하는 화살표의 행동도 오늘 사람이 직접 한 일이어야 한다. 애매하면 더하지 않는다.");
    expect(update).not.toContain("망설여지면 더하는 쪽");
    for (const m of [build, update]) {
      expect(m).toContain("사람이 직접 한 일을 하나씩 다시 적는다");
      expect(m).toContain("그럴듯해 보여도 사람이 하지 않은 도움은 넣지 않는다");
      expect(m).toContain("같은 물건 트리거는 금지다");
      expect(m).toContain("도움 화살표의 트리거는 로봇이 돕든 말든 사람이 여전히 할 행동이어야 한다");
      expect(m).toContain("처음 시작 상태(「idle」)는 FSM에 넣지 않는다");
      expect(m.indexOf("# 입력")).toBeLessThan(m.indexOf("# 기억의 모양"));
      expect(m.indexOf("# 기억의 모양")).toBeLessThan(m.indexOf("\n[규칙]\n"));
    }
  });

  it("영어판 밤 지시문: 같은 칸을 영어로 쓰고, 지어내지 말라는 줄과 규칙을 넣는다", () => {
    const en = texts(nightMessages(firstDay(), 540, "en"));
    for (const head of ["# Environment", "# Inputs", "# Task", "# How to build", "# Memory structure (user FSM)", "\n[Rules]\n", "# Answer fields"]) expect(en).toContain(head);
    expect(en).toContain("Never add help the person did not do");
    expect(en).toContain("Same-object triggers are forbidden");
    expect(en).toContain('Every state name is "<activity> ongoing" or "<activity> done"');
    expect(en).toContain("21:00:06 | state unknown | trigger 자리 떠남–소파");
    expect(en).toContain("21:00:06 | 자리 떠남–소파 in idle: ignored, no arrow to take");
    const update = texts(nightMessages({ ...firstDay(), previous: good }, 540, "en"));
    expect(update).toContain("# How to revise");
    expect(update).not.toContain("# How to build");
  });

  // 결정 4-4(사용자 12-03): 밤 LLM을 온도 0으로 한 번 돌린 판본을 그대로 쓴다
  it("밤 LLM은 온도 0으로 한 번 부르고, 규칙을 지킨 답을 받는다", async () => {
    const llm = fakeLlm([JSON.stringify(good)]);
    expect(await buildFsm(llm, firstDay())).toEqual({ fsm: good, errors: [], tries: 1, kept: false });
    expect(llm.generations).toEqual([expect.objectContaining({ temperature: 0 })]);
  });

  it("규칙을 어긴 답도 다시 묻지 않고 나온 판본 그대로 쓴다(어긴 곳은 적어 둔다)", async () => {
    const bad = { states: [{ id: "drinking ongoing", next: [] }] };
    const llm = fakeLlm(["```json\n" + JSON.stringify(bad) + "\n```", JSON.stringify(good)]);
    const built = await buildFsm(llm, firstDay());
    expect(built).toMatchObject({ fsm: bad, tries: 1, kept: false });
    expect(built.errors).toContain("상태 drinking ongoing: 짝인 drinking done이 없다");
    expect(llm.seen).toHaveLength(1);
  });

  it("FSM 모양이 아닌 답이나 LLM 실패면 다시 묻지 않고 전날 FSM을 그대로 쓴다", async () => {
    const input = { ...firstDay(), previous: good };
    for (const answer of ["모르겠다", new Error("시간 초과")]) {
      const llm = fakeLlm([answer, JSON.stringify(good)]);
      const built = await buildFsm(llm, input);
      expect(built).toMatchObject({ fsm: good, tries: 1, kept: true });
      expect(built.errors).toHaveLength(1);
      expect(llm.seen).toHaveLength(1);
    }
  });

  it("모양이 틀린 답은 어디가 틀렸는지 알려 준다", () => {
    expect(parseFsm('{"states": [{"id": "drinking ongoing", "timerSec": "10", "next": [{"on": "컵으로 마심", "to": "drinking done"}]}]}')).toEqual([
      "상태 drinking ongoing: timerSec는 숫자여야 한다",
      "화살표 drinking ongoing[0]: on(글 목록), to(글), action(글, 없으면 뺌) 모양이어야 한다",
    ]);
  });

  it("밤에 만든 FSM으로 다음 날 돕는다: 떠나고 10초 뒤 clear cup", async () => {
    const built = await buildFsm(fakeLlm([JSON.stringify(good)]), firstDay());
    const r = new UserFsmRunner(built.fsm);
    r.camera({ t: s(100), trigger: "컵으로 마심", state: "drinking ongoing" });
    r.camera({ t: s(102), trigger: "none", state: "drinking ongoing" });
    r.camera({ t: s(104), trigger: "자리 떠남–소파" });
    expect(r.camera({ t: s(114), trigger: "none" })).toEqual([
      { t: s(114), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(114), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
  });

  it("여러 활동: 낮 기록은 활동마다 상태를 「, 」로 잇고, 로봇 기록은 바꾼 활동을 줄 앞에 적는다. 지시문은 done 뜻·여러 활동·규칙 10을 준다", () => {
    const day = [
      { t: s(0), trigger: "none", states: ["drinking ongoing", "watching_tv ongoing"] },
      { t: s(2), trigger: "none", states: ["drinking ongoing", "watching_tv ongoing"] },
      { t: s(4), trigger: "tv off", state: "drinking ongoing" },
    ];
    expect(dayLines(day)).toEqual([
      "21:00:00 | 상태 drinking ongoing, watching_tv ongoing | 트리거 none",
      "21:00:04 | 상태 drinking ongoing | 트리거 tv off",
    ]);
    expect(dayLines(day, 540, "en")[0]).toBe("21:00:00 | state drinking ongoing, watching_tv ongoing | trigger none");
    const moved = [{ t: s(0), kind: "move" as const, trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" }];
    expect(happenedLines(moved)).toEqual(["21:00:00 | [watching_tv] drinking ongoing → watching_tv ongoing (tv on)"]);
    expect(happenedLines(moved, 540, "en")).toEqual(["21:00:00 | [watching_tv] drinking ongoing → watching_tv ongoing (tv on)"]);
    const ko = texts(nightMessages(firstDay()));
    expect(ko).toContain("10. 「<활동> done」으로 가는 화살표는 같은 활동의 상태에서만 나간다");
    expect(ko).toContain("- 여러 활동이 함께 켜져 있을 수 있다(예: TV를 보며 마심).");
    expect(ko).toContain("- 「<활동> done」은 그 활동이 남긴 것이 정리됨이다(컵을 치움·버림, TV 끔, 그릇 치움).");
    expect(ko.indexOf("# 기억의 모양")).toBeLessThan(ko.indexOf("- 여러 활동이 함께 켜져 있을 수 있다"));
    const en = texts(nightMessages(firstDay(), 540, "en"));
    expect(en).toContain("10. An arrow to \"<activity> done\" leaves only from a state of the same activity");
    expect(en).toContain("- Several activities can be on at once (e.g. drinking while watching TV).");
    expect(en).toContain("- \"<activity> done\" means what the activity left behind has been cleared away");
  });
});

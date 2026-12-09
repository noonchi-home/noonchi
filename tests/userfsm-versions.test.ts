// 밤 자기반성 → 사용자 FSM 판본.
// 낮 판단(/userfsm/happened 몸)을 그날 기록으로 쌓고, 밤에 night.ts로 한 번 만든 FSM을 그날 판본으로 저장한 뒤 날을 넘긴다.
// 다음 날은 그 판본으로 돈다. 날은 밤마다 나뉜다(1일 01 → 2일 02·03 → 3일 04~07 → 4일 08·09).
import { describe, expect, it } from "vitest";
import type { LlmMessage } from "../src/brain/llm/index.js";
import type { Lists, UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import type { FsmJudgment } from "../src/brain/userfsm/exec.js";
import { UserFsmVersions } from "../src/brain/manual/store.js";
import { reflectUserFsm, TIMER_SEC, WATCH_EDGE } from "../src/brain/manual/reflection.js";
import { MemoryGraph } from "../src/store/graph.js";

const lists: Lists = {
  states: ["drinking ongoing", "drinking done"],
  signals: ["left seat", "sat down", "drinking started"],
  actions: ["clear cup"],
};
const V1: UserFsm = { states: [
  { id: "drinking ongoing", next: [{ on: ["left seat"], action: "clear cup", to: "drinking done" }] },
  { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
] };
const V2: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 10, next: [
    { on: ["left seat"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["sat down"], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
  ] },
  { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
] };
const s = (sec: number) => Date.parse("2026-12-01T21:00:00+09:00") + sec * 1000;
const texts = (m: LlmMessage[]) => m.map((x) => (typeof x.content === "string" ? x.content : x.content.map((c) => c.text).join("\n"))).join("\n");

const fakeLlm = (answers: string[]) => {
  const seen: LlmMessage[][] = [];
  return { seen, complete: async (messages: LlmMessage[]) => { seen.push(messages); const a = answers.shift(); if (a === undefined) throw new Error("답이 더 없다"); return a; } };
};

/** 그날 FSM으로 카메라 결과를 돌려 노드가 내는 판단 꼴로 만든다(node.ts가 /userfsm/happened로 내는 몸). */
function day(fsm: UserFsm, rows: { t: number; trigger: string; said?: string }[]): FsmJudgment[] {
  const r = new UserFsmRunner(fsm);
  return rows.map((x) => {
    const happened = r.camera({ t: x.t, trigger: x.trigger, ...(x.said ? { state: x.said } : {}) });
    return { observed_ms: x.t, trigger: x.trigger, ...(x.said ? { said: x.said } : {}), happened, state: r.state };
  });
}

describe("사용자 FSM 판본: 밤마다 저장하고 날을 나눈다", () => {
  it("keeps independent timers and re-normalizes a new nightly sofa-off proposal", async () => {
    const v = UserFsmVersions.memory("h");
    const proposal: UserFsm = { states: [
      { id: "drinking ongoing", timerSec: 30, next: V2.states[0]!.next },
      V2.states[1]!,
      { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)", "turn off requested"], when: ["tv on"],
        action: "turn off tv", to: "watching_tv done" }] },
      { id: "watching_tv done", next: [] },
    ] };
    v.save({ fsm: proposal, tries: 1, kept: false, errors: [] }, s(1));
    const migration = v.migrateTvVacancyTimer(s(2));
    expect(migration.fsm.states[2]?.next).toEqual([
      { on: ["turn off requested"], when: ["tv on"], action: "turn off tv", to: "watching_tv done" },
      { on: ["left seat(sofa)"], when: ["tv on"], to: "watching_tv done" },
    ]);
    const learned = await reflectUserFsm(fakeLlm([JSON.stringify(proposal)]), v, lists, { atMs: s(3) });
    expect(learned.fsm.states[0]?.timerSec).toBe(30);
    expect(learned.fsm.states[2]?.next).toContainEqual({ on: ["left seat(sofa)"], when: ["tv on"], to: "watching_tv done" });
    expect(learned.fsm.states[2]?.next.some(edge => edge.on.includes("left seat(sofa)") && edge.action === "turn off tv")).toBe(false);
    expect(learned.fsm.states[3]).toMatchObject({ timerSec: 2, timerEvidence: "tv_viewing_area" });
    expect(v.migrateTvVacancyTimer(s(4)).version).toBe(learned.version);
    await v.close();
  });

  it("처음은 1일이고 빈 FSM(판본 0)으로 돈다", () => {
    const v = UserFsmVersions.memory("h");
    expect(v.day()).toBe(1);
    expect(v.latest()).toMatchObject({ version: 0, fsm: { states: [] } });
  });

  it("밤에 그날 기록으로 한 번 만든 FSM을 그날 판본으로 저장하고 다음 날로 넘긴다. 다음 날 runner는 그 판본으로 돕는다", async () => {
    const v = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "drinking started", said: "drinking ongoing" }, { t: s(6), trigger: "left seat" }])) v.record(j);
    const llm = fakeLlm([JSON.stringify(V1)]);
    const saved = await reflectUserFsm(llm, v, lists, { atMs: s(100) });
    expect(saved).toMatchObject({ version: 1, day: 1, fsm: V1, tries: 1, kept: false, errors: [] });
    expect(llm.seen).toHaveLength(1);
    expect(texts(llm.seen[0]!)).toContain("21:00:06 | 상태 unknown | 트리거 left seat");
    expect(v.day()).toBe(2);
    expect(v.latest().fsm).toEqual(V1);
    const r = new UserFsmRunner(v.latest().fsm);
    // LLM이 같은 상태를 두 번 말하면 그 상태로 맞춘다(run.ts align)
    r.camera({ t: s(200), trigger: "drinking started", state: "drinking ongoing" });
    r.camera({ t: s(202), trigger: "none", state: "drinking ongoing" });
    expect(r.camera({ t: s(206), trigger: "left seat" })).toContainEqual(expect.objectContaining({ kind: "action", action: "clear cup" }));
  });

  it("둘째 밤은 둘째 날 기록만 보고 전날 판본을 고친다(1일 01 → 2일 02·03)", async () => {
    const v = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat" }])) v.record(j);
    await reflectUserFsm(fakeLlm([JSON.stringify(V1)]), v, lists, { atMs: s(100) });
    for (const j of day(V1, [{ t: s(1000), trigger: "drinking started", said: "drinking ongoing" }, { t: s(1004), trigger: "sat down" }])) v.record(j);
    const first = JSON.stringify(v.latest().fsm);
    const llm = fakeLlm([JSON.stringify(V2)]);
    const saved = await reflectUserFsm(llm, v, lists, { atMs: s(2000) });
    expect(saved).toMatchObject({ version: 2, day: 2 });
    const sent = texts(llm.seen[0]!);
    expect(sent).toContain(`[전날 FSM]
${first}`);
    expect(first).toContain('"action":"clear cup"');
    expect(sent).toContain("21:16:44 | 상태 unknown | 트리거 sat down");
    expect(sent).not.toContain("21:00:00");
    expect(v.records(1)).toHaveLength(1);
    expect(v.records(2)).toHaveLength(2);
  });

  it("같은 판단이 다시 와도 한 번만 쌓고, 다시 열어도 판본과 날이 남는다", async () => {
    const graph = new MemoryGraph();
    const v = await UserFsmVersions.load(graph, "scope", "h");
    const [j, later] = day({ states: [] }, [{ t: s(6), trigger: "left seat" }, { t: s(0), trigger: "sat down" }]);
    v.record(j!);
    v.record(j!);
    v.record(later!);
    expect(v.records(1)).toEqual([j, later]);
    await reflectUserFsm(fakeLlm([JSON.stringify(V1)]), v, lists, { atMs: s(100) });
    await v.close();
    const again = await UserFsmVersions.load(graph, "scope", "h");
    expect(again.day()).toBe(2);
    expect(again.latest()).toMatchObject({ version: 1, day: 1, fsm: V1 });
    expect(again.records(1)).toEqual([j, later]);
    again.record(j!);
    expect(again.records(2)).toEqual([]);
    const other = await UserFsmVersions.load(graph, "scope", "other");
    expect(other.day()).toBe(1);
    expect(other.records(1)).toEqual([]);
    await Promise.all([again.close(), other.close()]);
  });

  it("밤 LLM이 낸 전이는 그대로 두고 타이머 초만 16초로 저장한다", async () => {
    const v = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat" }])) v.record(j);
    const saved = await reflectUserFsm(fakeLlm([JSON.stringify(V2)]), v, lists, { atMs: s(100) });
    expect(TIMER_SEC).toBe(16);
    const [ongoing, done] = saved.fsm.states;
    expect(ongoing).toMatchObject({ id: "drinking ongoing", timerSec: 16 });
    expect(done!.timerSec).toBeUndefined();
    const edges = (f: UserFsm) => f.states.map((x) => x.next.map((e) => [x.id, e.on, e.action ?? null, e.to]));
    expect(edges(saved.fsm)).toEqual(edges(V2));
    expect(v.latest().fsm).toEqual(saved.fsm);
    // 다음 날 runner: 떠나고 16초 뒤 Timeout → 컵 치우기
    const r = new UserFsmRunner(v.latest().fsm);
    r.camera({ t: s(200), trigger: "drinking started", state: "drinking ongoing" });
    r.camera({ t: s(202), trigger: "none", state: "drinking ongoing" });
    r.camera({ t: s(204), trigger: "left seat" });
    expect(r.camera({ t: s(219), trigger: "none" })).toEqual([]);
    expect(r.camera({ t: s(221), trigger: "none" })).toContainEqual({ t: s(220), kind: "action", trigger: "Timeout", action: "clear cup" });
  });

  it("음수 타이머를 쓰는 판본에는 확인된 소파 시청으로 컵을 치우는 전이를 넣는다", async () => {
    expect(WATCH_EDGE).toEqual({ on: ["watching tv from sofa"], action: "clear cup", to: "watching_tv ongoing" });
    const tv = [
      { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
      { id: "watching_tv done", next: [{ on: ["tv on"], to: "watching_tv ongoing" }] },
    ];
    const V3: UserFsm = { states: [
      { id: "drinking ongoing", timerSec: 7, next: [
        { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
        { on: ["sat down(chair)", "sat down(sofa)"], action: "Stop_Timer", to: "drinking ongoing" },
        { on: ["tv on"], to: "drinking ongoing" },
        { on: ["Timeout"], action: "clear cup", to: "drinking done" },
      ] },
      { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
      ...tv,
    ] };
    const v = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat(chair)" }])) v.record(j);
    const saved = await reflectUserFsm(fakeLlm([JSON.stringify(V3)]), v, lists, { atMs: s(100) });
    expect(saved.fsm.states[0]).toEqual({ id: "drinking ongoing", timerSec: TIMER_SEC, next: [
      { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
      { on: ["sat down(chair)"], action: "Stop_Timer", to: "drinking ongoing" },
      { on: ["tv on"], to: "drinking ongoing" },
      { on: ["Timeout"], action: "clear cup", to: "drinking done" },
      WATCH_EDGE,
    ] });
    expect(saved.fsm.states[1]).toEqual(V3.states[1]);
    expect(saved.fsm.states.find(state => state.id === "watching_tv ongoing")?.next).toContainEqual({
      on: ["left seat(sofa)"], to: "watching_tv done",
    });
    expect(saved.fsm.states.find(state => state.id === "watching_tv done")).toMatchObject({
      timerEvidence: "tv_viewing_area", timerSec: 2,
      next: expect.arrayContaining([{ on: ["Timeout"], action: "turn off tv", to: "watching_tv done" }]),
    });
    // 다음 날 09: 소파에서 시청한 사진과 같은 TV의 전원 신호로 타이머를 끄고 컵을 치운다.
    const r = new UserFsmRunner(v.latest().fsm);
    r.camera({ t: s(200), trigger: "drinking started", state: "drinking ongoing" });
    r.camera({ t: s(202), trigger: "none", state: "drinking ongoing" });
    r.camera({ t: s(204), trigger: "left seat(chair)" });
    r.camera({ t: s(206), trigger: "sat down(sofa)" });
    r.appliance({ t: s(207), trigger: "tv on", deviceId: "tv" });
    expect(r.camera({ t: s(208), trigger: "none" }).filter(h => h.kind === "action")).toEqual([]);
    r.observeSofa({ t: s(209), frame_id: "photo-209", observation: { kind: "watching", device_id: "tv", person_id: "person" } });
    expect(r.camera({ t: s(209), trigger: "none" })).toContainEqual(expect.objectContaining({ t: s(209), kind: "action",
      trigger: "watching tv from sofa", action: "clear cup", viewing: { device_id: "tv", person_id: "person", frame_id: "photo-209", power_on_ms: s(207), watching_ms: s(209) } }));
    expect(r.state).toBe("watching_tv ongoing");
    // 타이머 없는 판본(V2 꼴)과 시청 중이 없는 판본에는 넣지 않는다
    const V2tv: UserFsm = { states: [
      { id: "drinking ongoing", next: [{ on: ["left seat(chair)"], action: "clear cup", to: "drinking done" }] },
      { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
      ...tv,
    ] };
    const w = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat(chair)" }])) w.record(j);
    const noCupTimer = (await reflectUserFsm(fakeLlm([JSON.stringify(V2tv)]), w, lists, { atMs: s(100) })).fsm;
    expect(noCupTimer.states.slice(0, 2)).toEqual(V2tv.states.slice(0, 2));
    expect(noCupTimer.states.find(state => state.id === "watching_tv done")?.timerSec).toBe(2);
    const x = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat" }])) x.record(j);
    expect((await reflectUserFsm(fakeLlm([JSON.stringify(V2)]), x, lists, { atMs: s(100) })).fsm.states[0]!.next).toEqual(V2.states[0]!.next);
  });

  // 타이머 끝 알람의 판단(node.ts: trigger Timeout, said 없음)은 LLM이 본 카메라 결과가 아니다(실제 08: Timeout을 끝나는 때 낸다)
  it("타이머 끝 알람의 판단은 낮 카메라 줄에 넣지 않고 그 한 일(Timeout 행동)만 남긴다", async () => {
    const v = UserFsmVersions.memory("h");
    const r = new UserFsmRunner(V2);
    const rows: FsmJudgment[] = [];
    const cam = (t: number, trigger: string, said?: string) => {
      const happened = r.camera({ t, trigger, ...(said ? { state: said } : {}) });
      rows.push({ observed_ms: t, trigger, ...(said ? { said } : {}), happened, state: r.state });
    };
    cam(s(0), "drinking started", "drinking ongoing");
    cam(s(2), "none", "drinking ongoing");
    cam(s(4), "left seat");
    rows.push({ observed_ms: s(14), trigger: "Timeout", happened: r.clock(s(14)), state: r.state });
    for (const j of rows) v.record(j);
    const llm = fakeLlm([JSON.stringify(V2)]);
    await reflectUserFsm(llm, v, lists, { atMs: s(100) });
    const sent = texts(llm.seen[0]!);
    expect(sent).toContain("21:00:04 | 상태 unknown | 트리거 left seat");
    expect(sent).not.toContain("트리거 Timeout");
    expect(sent).toContain("21:00:14 | 행동 clear cup (Timeout)");
  });

  it("FSM이 아닌 답이면 전날 판본을 그대로 이어 쓰고(kept) 날은 넘긴다", async () => {
    const v = UserFsmVersions.memory("h");
    for (const j of day({ states: [] }, [{ t: s(0), trigger: "left seat" }])) v.record(j);
    await reflectUserFsm(fakeLlm([JSON.stringify(V1)]), v, lists, { atMs: s(100) });
    const saved = await reflectUserFsm(fakeLlm(["모르겠다"]), v, lists, { atMs: s(2000) });
    expect(saved).toMatchObject({ version: 2, day: 2, fsm: V1, kept: true });
    expect(v.day()).toBe(3);
  });

  it("여러 활동을 말한 판단(said_states)은 밤의 낮 기록 줄에 활동마다의 상태로 들어간다", async () => {
    const v = UserFsmVersions.memory("h");
    v.record({ observed_ms: s(0), trigger: "none", said_states: ["drinking ongoing", "watching_tv ongoing"], happened: [], state: "idle" });
    const llm = fakeLlm([JSON.stringify(V1)]);
    await reflectUserFsm(llm, v, lists, { atMs: s(100) });
    expect(texts(llm.seen[0]!)).toContain("21:00:00 | 상태 drinking ongoing, watching_tv ongoing | 트리거 none");
  });
});

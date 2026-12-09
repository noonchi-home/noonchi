// 사용자 FSM 서버 잇기(src/server/home/userfsm.ts): /userfsm/happened → 그날 기록 · 행동 실행(판단 기록 · TV 끄기 요청), 밤 → 새 판본.
import { describe, expect, it } from "vitest";
import type { DecisionRecord } from "../src/contract/events.js";
import type { HouseholdPhoto, WorldObject, WorldView } from "../src/contract/world.js";
import type { FsmTimerTrace } from "../src/contract/userfsm.js";
import type { FsmJudgment } from "../src/brain/index.js";
import { UserFsmVersions } from "../src/brain/manual/store.js";
import { MemoryGraph } from "../src/store/graph.js";
import type { LlmMessage } from "../src/brain/llm/index.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmJudge } from "../src/brain/userfsm/node.js";
import { withTvVacancyTimer } from "../src/brain/userfsm/tv-vacancy-policy.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import { WATCH_EDGE } from "../src/brain/userfsm/sofa-viewing.js";
import { HOUSEHOLD_KINDS } from "../src/devices/kinds.js";
import type { TriggerFacts } from "../src/goal/triggers.js";
import type { HomeCore } from "../src/server/home/core.js";
import { HomeTrace } from "../src/server/home/trace.js";
import { onUserFsmJudgment, startUserFsmAct, userFsmNight, userFsmTimerSnapshot, userFsmTvAllowed } from "../src/server/home/userfsm.js";

const T = (sec: number) => Date.parse("2026-12-03T10:00:00+09:00") + sec * 1000;
const fact = (value: string) => ({ value, certainty: "confirmed" as const, at_ms: T(0), since_ms: T(0) });
const cup: WorldObject = {
  id: "cup_1", cls: "cup", position: [7, 0.75, 3], surface: "table_1", surface_label: "식탁", room: "living", error_m: null, status: "present",
  first_seen_ms: T(0), last_seen_ms: T(30), last_in_view_ms: T(30), facts: { place: fact("on_table") }, answered_ms: T(30), devices: [],
  closer_hold: false, followed_by: null,
} as unknown as WorldObject;
const view = { at_ms: T(30), objects: [cup], fixtures: [], devices: [], person: { visible: false, count: 0, holding: [], facts: {} },
  household_photo: null, vlm_missing: 0, yolo_missing: 0 } as unknown as WorldView;
const V3: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 16, next: [
    { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
  ] },
  { id: "drinking done", next: [{ on: ["drinking started"], to: "drinking ongoing" }] },
  { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
  { id: "watching_tv done", next: [] },
] };

function rig(onDecision?: (end: number | null) => void) {
  const pushed: [string, any][] = [];
  let now = T(40);
  let world = view;
  const powered = new Map([["tv_living", "on"], ["tv_other", "on"]]);
  const sources = new Map<number, string>();
  const core = {
    ctx: { log: () => {}, env: {}, history: { db: { offsetMinutes: 540 } } },
    twin: { home: { id: "h" } },
    specOf: new Map([["tv_living", { kind: HOUSEHOLD_KINDS.viewerPower }], ["lamp", { kind: "light" }]]),
    out: { brain: { push: (topic: string, body: unknown) => {
      pushed.push([topic, body]);
      if (topic === "/brain/decision") onDecision?.(core.userFsmTimerEnd);
      return true;
    } } },
    brainMirror: { rev: () => 7, view: () => world },
    epoch: { boot: "test", home: "h" },
    signals: { powerStamp: (device: string) => ({ power: powered.get(device), generation: 2 }) },
    phone: { cameraInput: (_ref: string, ms: number) => ({ evidence: { medium: "phone", ref: sources.get(ms) ?? "live:test" } }) },
    tracker: { placed: () => new Map(), prepareManualCup: () => {}, cancelFsmCup: () => {}, fsmNotice: () => {} },
    nowMs: () => now,
    view: () => world,
    userFsm: { states: [] }, userFsmVersions: null, userFsmAct: null, userFsmTv: null,
  } as unknown as HomeCore;
  startUserFsmAct(core, UserFsmVersions.memory("h"));
  core.userFsm = V3;
  const photo = (sec: number, options: { watch?: string; off?: string; since?: number; people?: number; room?: string; source?: string } = {}) => {
    now = T(sec);
    if (options.source) sources.set(now, options.source);
    const room = options.room ?? "living";
    const count = options.people ?? (options.watch ? 1 : 0);
    const proof = { person_count: count, watching_tv: options.watch } as HouseholdPhoto["proof"];
    const household_photo: HouseholdPhoto = {
      id: "frame-" + sec, serial: sec * 10, at_ms: now, proof,
      ...(options.off ? { sofa_viewing: { kind: "screen_off" as const, device_id: options.off } } : {}),
    };
    world = { ...view, at_ms: now, frame_ms: now, household_photo, person: { ...view.person, count } };
    const facts: TriggerFacts = {
      tvRooms: new Map([["tv_living", "living"], ["tv_other", "office"]]),
      photoValidUntil: now + 1500,
      vacant: options.since === undefined ? new Map() : new Map([[room, T(options.since)]]),
      read: t => ({ value: t.kind === "noViewer" && t.room === room && options.since !== undefined &&
        sec - options.since >= t.ms / 1000 && count === 0, observed_ms: now, rev: 7 }),
      observes: () => false, seesNobody: () => false, trail: [], mealSeated: { value: "unknown", observed_ms: null, rev: null },
    };
    core.userFsmTv?.observe(world, facts);
  };
  return { core, pushed, at: (ms: number) => { now = ms; }, photo, powered,
    sourceAt: (sec: number, source: string) => sources.set(T(sec), source) };
}

const judgment = (sec: number, trigger: string, happened: FsmJudgment["happened"], state: string): FsmJudgment =>
  ({ observed_ms: T(sec), trigger, happened, state });

describe("사용자 FSM 서버 잇기", () => {
  function managed() {
    const server = rig();
    const { core, at, photo } = server;
    core.userFsm = withTvVacancyTimer(V3);
    const trace = core.trace = new HomeTrace("b:h", () => core.nowMs(), () => {});
    const answers = ["none", "none", "left seat(sofa)"];
    const judge = new UserFsmJudge({
      fsm: () => core.userFsm,
      llm: { complete: async () => JSON.stringify({ observation: "", reasoning: "", state: "watching_tv ongoing", trigger: answers.shift() ?? "none" }) },
      lists: { states: core.userFsm.states.map(state => state.id), triggers: [{ name: "left seat(sofa)", rule: "leaving" }] },
      offsetMinutes: 540,
      judged: (j, timers) => trace.userFsm(j, timers),
      publish: j => onUserFsmJudgment(core, j),
    });
    core.userFsmNode = { judge } as NonNullable<HomeCore["userFsmNode"]>;
    const watchThenLeave = async () => {
      for (const sec of [96, 97, 98]) {
        photo(sec, sec < 98 ? { watch: "tv_living" } : {});
        const current = core.view()!;
        judge.photo({ ...current, person: { ...current.person, visible: sec < 98,
          facts: sec < 98 ? { posture_rel: { ...fact("sitting_on.sofa"), at_ms: T(sec), since_ms: T(96) } } : {} } });
        await judge.idle();
      }
    };
    const frame = (sec: number, options: { match?: boolean; device?: string; offset?: number; stream?: string; narrow?: boolean; viewer?: boolean } = {}) => {
      at(T(sec));
      core.userFsmTv!.picture({
        device: options.device ?? "tv_living", stream: options.stream ?? "archive", anchor_ms: T(97), observed_ms: T(sec),
        offset_ms: options.offset ?? sec * 1000, reading: options.narrow ? "uncertain" : options.viewer ? "other_person_present" : "viewing_area_empty",
        panel_matched: options.match ?? true, frame_id: "frame-" + sec, rev: 7,
      });
    };
    return { ...server, trace, judge, watchThenLeave, frame };
  }

  it("leaves the watching state immediately and selects TV-off once after two seconds of proved vacancy", async () => {
    const { core, pushed, photo, trace, judge, watchThenLeave, frame, at } = managed();
    await watchThenLeave();
    expect(judge.state).toBe("watching_tv done");
    expect(pushed).toEqual([]);
    expect(userFsmTimerSnapshot(core).end_ms).toBeNull();
    frame(100, { device: "tv_other" });
    frame(101);
    expect(userFsmTimerSnapshot(core)).toMatchObject({ timer_ends: { watching_tv: T(103) } });
    frame(101.5, { narrow: true });
    frame(102);
    at(T(103));
    expect(pushed).toEqual([]);
    frame(103);
    const job = pushed[0]?.[1];
    expect(job).toMatchObject({ op: "offer", target_id: "tv_living" });
    expect(userFsmTvAllowed(core, job)).toBe(true);
    frame(104);
    expect(pushed).toHaveLength(1);
    expect(userFsmTimerSnapshot(core).end_ms).toBeNull();
    const rows = trace.snapshot().rows;
    const start = rows.find(row => row.fsm === "timer_start");
    const end = rows.find(row => row.fsm === "timer_end");
    const select = rows.find(row => row.fsm === "action");
    expect(start).toMatchObject({ started_ms: T(101), output: "\ud0c0\uc774\uba38 \uc2dc\uc791 \u00b7 2\ucd08", refs: { timer_activity: "watching_tv", object_id: "tv_living" } });
    expect(end).toMatchObject({ started_ms: T(103), input: "TV \uc2dc\uccad \uad6c\uc5ed",
      refs: { timer_activity: "watching_tv", object_id: "tv_living" } });
    expect(rows.find(row => row.id === end?.cause_id)).toMatchObject({ event: "tv_evidence", refs: {
      object_id: "tv_living", evidence: { source: "photo", originId: "frame-103", observedMs: T(103) },
    } });
    expect(select?.cause_id).toBe(end?.id);
    core.userFsmTv!.complete(job.id);
    photo(105, { people: 1 });
    expect(pushed).toHaveLength(1);
  });

  it("restarts only from fresh vacancy after a missed frame to avoid stale elapsed time", async () => {
    const { core, pushed, trace, watchThenLeave, frame } = managed();
    await watchThenLeave();
    frame(100);
    frame(102);
    frame(103);
    expect(pushed).toEqual([]);
    expect(userFsmTimerSnapshot(core)).toMatchObject({ timer_ends: { watching_tv: T(104) } });
    expect(trace.snapshot().rows.some(row => row.fsm === "timer_stop")).toBe(true);
    frame(104);
    expect(pushed).toHaveLength(1);
  });

  it.each(["viewer", "registered viewer", "power", "reentry"])("drops expiration when %s wins at the deadline", async reason => {
    const { core, pushed, photo, powered, trace, at, watchThenLeave, frame } = managed();
    await watchThenLeave();
    frame(100);
    frame(101);
    at(T(102));
    if (reason === "viewer") photo(102, { people: 1 });
    if (reason === "registered viewer") frame(102, { viewer: true });
    if (reason === "power") powered.set("tv_living", "off");
    if (reason === "reentry") onUserFsmJudgment(core, judgment(102, "sat down(sofa)", [], "watching_tv ongoing"));
    frame(102);
    expect(pushed).toEqual([]);
    expect(userFsmTimerSnapshot(core).end_ms).toBeNull();
    expect(trace.snapshot().rows.filter(row => row.fsm === "timer_stop")).toHaveLength(1);
    expect(trace.snapshot().rows.filter(row => row.fsm === "timer_end")).toHaveLength(0);
  });

  it("uses fresh whole-zone observations on a recording without registered picture pairs", async () => {
    const { core, pushed, photo, watchThenLeave } = managed();
    core.ctx.env.NOONCHI_VIDEO_EXECUTION = "1";
    core.manualTv = { recordedStamp: (device: string) => core.signals.powerStamp(device) } as HomeCore["manualTv"];
    await watchThenLeave();
    photo(100, { since: 100 });
    expect(userFsmTimerSnapshot(core)).toMatchObject({ timer_ends: { watching_tv: T(102) } });
    photo(101, { since: 100 });
    expect(pushed).toEqual([]);
    photo(102, { since: 100 });
    expect(pushed).toEqual([["/brain/tv_intent", expect.objectContaining({ op: "offer", target_id: "tv_living" })]]);
  });

  it("loads a persisted vacancy-timer policy without rewriting the archived policy", async () => {
    const { core } = rig();
    const graph = new MemoryGraph();
    const versions = await UserFsmVersions.load(graph, "runtime", "h");
    versions.save({ fsm: V3, tries: 1, kept: false, errors: [] }, T(10));
    await versions.close();

    startUserFsmAct(core, await UserFsmVersions.load(graph, "runtime", "h"));
    expect(core.userFsmVersions!.versions()).toMatchObject([
      { version: 1, day: 1, fsm: V3 },
      { version: 2, day: 1, migration: "tv_vacancy_timer" },
    ]);
    expect(core.userFsm.states.find(s => s.id === "watching_tv done")).toMatchObject({
      timerSec: 2, timerEvidence: "tv_viewing_area",
      next: expect.arrayContaining([{ on: ["Timeout"], action: "turn off tv", to: "watching_tv done" }]),
    });
    expect(core.userFsm.states.find(s => s.id === "watching_tv ongoing")?.next).toContainEqual({
      on: ["left seat(sofa)"], to: "watching_tv done",
    });
    expect(core.userFsm.states.find(s => s.id === "drinking ongoing")?.timerSec).toBe(16);
    await core.userFsmVersions!.close();

    startUserFsmAct(core, await UserFsmVersions.load(graph, "runtime", "h"));
    expect(core.userFsmVersions!.versions()).toHaveLength(2);
    await core.userFsmVersions!.close();
  });

  it("실시간 대시보드와 재접속에 같은 FSM 기한을 보내고 취소 때 비운다", () => {
    const { core, at } = rig();
    const sent: unknown[] = [];
    core.app = { broadcast: (message: unknown) => { sent.push(message); } } as HomeCore["app"];
    const j = judgment(37, "left seat", [], "drinking ongoing");
    onUserFsmJudgment(core, { ...j, timer_end_ms: T(45) });
    at(T(42));
    onUserFsmJudgment(core, { ...j, timer_end_ms: T(45) });
    expect(userFsmTimerSnapshot(core)).toEqual({ type: "userfsm_timer", end_ms: T(45), now_ms: T(42) });
    onUserFsmJudgment(core, j);
    expect(sent).toEqual([{ type: "userfsm_timer", end_ms: T(45), now_ms: T(40) }, { type: "userfsm_timer", end_ms: null, now_ms: T(42) }]);
  });
  it("처음은 빈 판본(0)으로 돌고, 판단마다 그날 기록에 쌓는다", () => {
    const { core } = rig();
    expect(core.userFsmVersions!.latest()).toMatchObject({ version: 0, fsm: { states: [] } });
    onUserFsmJudgment(core, judgment(20, "drinking started", [], "drinking done"));
    expect(core.userFsmVersions!.records(1)).toHaveLength(1);
  });

  it("Timeout의 clear cup은 식탁 위 그 컵의 컵 치우기 판단 기록(/brain/decision, 검사 통과)이 된다", () => {
    const { core, pushed } = rig();
    onUserFsmJudgment(core, judgment(44, "none", [{ t: T(43), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: T(43), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" }], "drinking done"));
    const decisions = pushed.filter(([topic]) => topic === "/brain/decision");
    expect(decisions).toHaveLength(1);
    const body = decisions[0]![1] as { decision: DecisionRecord; rev: number; check: { ok: boolean } };
    expect(body.rev).toBe(7);
    expect(body.check.ok).toBe(true);
    expect(body.decision).toMatchObject({ action: "컵 치우기", manualCup: { target: "cup_1", userFsm: true } });
  });

  it("dispatches the preplanned cup cleanup only after both signals and after clearing the drinking timer", () => {
    const endAtDecision: (number | null)[] = [];
    const { core, pushed } = rig(end => endAtDecision.push(end));
    const fsm = structuredClone(V3);
    fsm.states[0]!.next.push(WATCH_EDGE);
    core.userFsm = fsm;
    const runner = new UserFsmRunner(fsm);
    const trace = core.trace = new HomeTrace("b:h", () => core.nowMs(), () => {});
    const judge = (sec: number, trigger: string) => {
      const timers: FsmTimerTrace[] = [];
      const happened = runner.camera({ t: T(sec), trigger }, T(sec), timers);
      const end = runner.timerEnd();
      const j = { observed_ms: T(sec), trigger, happened, state: runner.state, rejected: [], ...(end !== null ? { timer_end_ms: end } : {}) };
      trace.userFsm(j, timers);
      onUserFsmJudgment(core, j);
    };
    judge(20, "drinking started");
    judge(22, "left seat(chair)");
    runner.appliance({ t: T(23), trigger: "tv on", deviceId: "tv_living" });
    judge(24, "sat down(sofa)");
    expect(pushed).toEqual([]);
    expect(core.userFsmTimerEnd).toBe(T(38));
    expect(trace.snapshot().rows.some(row => row.fsm === "action")).toBe(false);
    runner.observeSofa({ t: T(25), frame_id: "viewing-25",
      observation: { kind: "watching", device_id: "tv_living", person_id: "person" } });
    judge(25, "none");
    expect(endAtDecision).toEqual([null]);
    expect(pushed).toMatchObject([["/brain/decision", { check: { ok: true },
      decision: { action: "컵 치우기", tasks: ["컵 치우기"], manualCup: { target: "cup_1", userFsm: true },
        textSent: "drinking ongoing · TV power on + watching TV from the sofa → clear cup" } }]]);
    expect(core.userFsmVersions!.records(1).at(-1)?.happened).toContainEqual(expect.objectContaining({
      kind: "action", viewing: { device_id: "tv_living", person_id: "person", frame_id: "viewing-25", power_on_ms: T(23), watching_ms: T(25) },
    }));
    const operations = trace.snapshot().rows;
    const selected = operations.filter(row => row.fsm === "action");
    expect(selected).toEqual([expect.objectContaining({ input: "TV 켜짐 + 소파에서 TV 시청", output: "컵 치우기", refs: expect.objectContaining({ decision_id: pushed[0]?.[1].decision.id }) })]);
    expect(operations.find(row => row.id === selected[0]?.cause_id)).toMatchObject({ fsm: "check", output: "소파에서 TV 시청" });
    expect(operations.find(row => row.output === "TV 켜짐")).toMatchObject({ event: "trigger" });
    expect(operations.find(row => row.fsm === "timer_stop")).toMatchObject({ output: "타이머 멈춤" });
    judge(26, "none");
    expect(endAtDecision).toEqual([null]);
  });

  it("기록에는 자리 확인 타이머 변경을 추가하지 않고 Trace에만 실제 타이머 흐름을 남긴다", () => {
    const runner = new UserFsmRunner(V3);
    const trace = new HomeTrace("b:h", () => T(60), () => {});
    const feed = (sec: number, trigger: string) => {
      const timers: FsmTimerTrace[] = [];
      const happened = runner.camera({ t: T(sec), trigger }, T(sec), timers);
      trace.userFsm({ observed_ms: T(sec), trigger, happened, state: runner.state, rejected: [] }, timers);
      return happened;
    };
    feed(20, "drinking started");
    feed(22, "left seat(chair)");
    expect(feed(25, "seat out of view")).toEqual([]);
    expect(feed(26, "seat out of view")).toEqual([]);
    expect(feed(30, "none")).toEqual([]);
    expect(feed(43, "none").map(row => row.kind)).toEqual(["action", "move"]);
    expect(trace.snapshot().rows.filter(row => row.fsm?.startsWith("timer_")).map(row => [row.fsm, row.output])).toEqual([
      ["timer_start", "타이머 시작 · 16초"], ["timer_pause", "타이머 일시 정지 · 13초 남음"],
      ["timer_resume", "타이머 재개 · 13초 남음"], ["timer_end", "타이머 끝남"],
    ]);
  });

  it("holds the learned TV-off action when no camera photo shows a vacant viewing area", () => {
    const { core, pushed, at } = rig();
    at(T(101));
    onUserFsmJudgment(core, judgment(101, "left seat(sofa)", [{ t: T(101), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: T(101), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" }], "watching_tv done"));
    expect(pushed.filter(([topic]) => topic === "/brain/tv_intent")).toEqual([]);
  });

  function leave(core: HomeCore, at: number, observed = at) {
    onUserFsmJudgment(core, judgment(observed, "left seat(sofa)", [
      { t: T(at), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: T(at), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" },
    ], "watching_tv done"));
  }

  it("waits for whole viewing-area vacancy, links the learned selection to the evidence, and revokes stale authorization", () => {
    const { core, pushed, photo, at } = rig();
    const trace = core.trace = new HomeTrace("b:h", () => core.nowMs(), () => {});
    photo(96, { watch: "tv_other", room: "office" });
    photo(97, { watch: "tv_living" });
    at(T(98));
    leave(core, 98);
    photo(100, { since: 98, people: 1 });
    photo(102, { since: 100, room: "office" });
    photo(104, { since: 103 });
    expect(pushed).toEqual([]);
    photo(105, { since: 103 });
    expect(pushed).toEqual([["/brain/tv_intent", expect.objectContaining({ op: "offer", source: "manual_fsm", target_id: "tv_living" })]]);
    const job = pushed[0]?.[1];
    expect(userFsmTvAllowed(core, job)).toBe(true);
    expect(userFsmTvAllowed(core, { ...job, target_id: "tv_other" })).toBe(false);
    expect(userFsmTvAllowed(core, { ...job, until_ms: job.until_ms + 1 })).toBe(false);
    const rows = trace.snapshot().rows;
    const vacant = rows.find(row => row.event === "tv_evidence");
    expect(vacant).toMatchObject({ refs: { request_id: job.id, object_id: "tv_living" }, started_ms: T(105) });
    expect(rows.find(row => row.fsm === "action")).toMatchObject({ cause_id: vacant?.id, refs: { request_id: job.id } });
    at(T(107));
    expect(userFsmTvAllowed(core, job)).toBe(false);
    photo(108, { people: 1 });
    expect(pushed[1]?.[1]).toMatchObject({ id: job.id, op: "withdraw" });
    leave(core, 98);
    photo(111, { since: 109 });
    expect(pushed).toHaveLength(2);
  });

  it.each(["reentry", "dark screen", "already off", "camera change"])("drops a pending request on %s", reason => {
    const { core, pushed, photo, powered, at } = rig();
    photo(97, { watch: "tv_living" });
    at(T(98));
    leave(core, 98);
    if (reason === "reentry") {
      at(T(99));
      onUserFsmJudgment(core, judgment(99, "sat down(sofa)", [], "watching_tv ongoing"));
    } else if (reason === "dark screen") photo(99, { off: "tv_living" });
    else if (reason === "already off") powered.set("tv_living", "off");
    else photo(99, { source: "different" });
    photo(103, { since: 100 });
    expect(pushed).toEqual([]);
  });

  it("does not withdraw a TV request that already returned an execution result", () => {
    const { core, pushed, photo, at } = rig();
    photo(97, { watch: "tv_living" });
    at(T(98));
    leave(core, 98);
    photo(102, { since: 100 });
    const job = pushed[0]?.[1];
    expect(job).toMatchObject({ op: "offer" });
    core.userFsmTv?.complete(job.id);
    photo(105, { people: 1 });
    expect(userFsmTvAllowed(core, job)).toBe(false);
    expect(pushed).toHaveLength(1);
  });

  it("binds rounded leave triggers to their exact replay photo and requires a registered wider-area sequence", () => {
    const { core, pushed, photo, at, sourceAt } = rig();
    photo(99.2, { watch: "tv_living", source: "take-1" });
    sourceAt(99.615, "take-1");
    at(T(99.8));
    leave(core, 99, 99.615);
    const frame = (sec: number, reading: "same_position_empty" | "viewing_area_empty", panel_matched = true) => {
      at(T(sec));
      sourceAt(sec, "take-1");
      core.userFsmTv?.picture({ device: "tv_living", stream: "archived", anchor_ms: T(99.2), observed_ms: T(sec),
        offset_ms: sec * 1000, reading, panel_matched, rev: 7 });
    };
    [102, 103, 104].forEach(sec => frame(sec, "same_position_empty"));
    expect(pushed).toEqual([]);
    frame(105, "viewing_area_empty");
    frame(106, "viewing_area_empty", false);
    frame(107, "viewing_area_empty");
    frame(108.2, "viewing_area_empty");
    expect(pushed).toEqual([]);
    frame(109.4, "viewing_area_empty");
    const job = pushed[0]?.[1];
    expect(job).toMatchObject({ op: "offer", target_id: "tv_living" });
    at(T(110.7));
    expect(userFsmTvAllowed(core, job)).toBe(true);
    at(T(111));
    expect(userFsmTvAllowed(core, job)).toBe(false);
  });

  it("밤은 그날 기록으로 새 판본을 저장하고 판단 노드 FSM을 그 판본으로 바꾼다(타이머 16초)", async () => {
    const { core } = rig();
    onUserFsmJudgment(core, judgment(20, "drinking started", [], "drinking done"));
    const llm = { complete: async (_m: LlmMessage[]) => JSON.stringify({ ...V3, states: V3.states.map((s) => (s.timerSec ? { ...s, timerSec: 10 } : s)) }) };
    const saved = await userFsmNight(core, llm);
    expect(saved).toMatchObject({ version: 1, day: 1 });
    expect(core.userFsm).toBe(saved.fsm);
    expect(core.userFsm.states.find((s) => s.id === "drinking ongoing")?.timerSec).toBe(16);
    expect(core.userFsmVersions!.day()).toBe(2);
  });
});

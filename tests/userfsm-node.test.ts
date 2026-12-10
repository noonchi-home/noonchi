// 사용자 FSM 판단 노드(src/brain/userfsm/node.ts): 새 집 사진(VLM 답)마다 World → 판단 글(KeywordGraph) → Trigger Perception(TriggerPicker) → 사용자 FSM(UserFsmRunner).
// 가전 바뀜(/device/changes)은 가전 Trigger로 runner에 들어간다. 판단마다 /userfsm/happened 하나를 낸다.
// 녹화 재생은 판단 LLM 답을 녹화 자리마다 저장해 다시 쓴다(src/brain/userfsm/recorded.ts).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BusNode, MemoryBus, VirtualClock, type Body } from "../src/bus/index.js";
import type { WorldFact, WorldObject, WorldPerson, WorldView } from "../src/contract/world.js";
import { observedPower } from "../src/devices/power-evidence.js";
import { MemoryHub } from "../src/devices/hub/memory.js";
import { SignalHub } from "../src/devices/hub/signals.js";
import { RelayLink } from "../src/devices/relay/link.js";
import { RecordedRelay, recordedSignals } from "../src/devices/relay/recorded.js";
import { loadTwin } from "../src/layout/twin-files.js";
import { CAMERA_TRIGGERS, STATES } from "../src/brain/keyword/lists.js";
import type { LlmMessage } from "../src/brain/llm/index.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { ApplianceTriggers, startUserFsmNode, UserFsmJudge } from "../src/brain/userfsm/node.js";
import { WATCH_EDGE } from "../src/brain/userfsm/sofa-viewing.js";
import { JudgmentFiles, judgmentKey } from "../src/brain/userfsm/recorded.js";
import type { PickLists } from "../src/brain/userfsm/pick.js";

const T = (sec: number) => Date.parse("2026-12-03T10:00:00+09:00") + sec * 1000;
const OFFSET = 540;
const fact = (value: string, since: number, at: number): WorldFact => ({ value, at_ms: at, since_ms: since, certainty: "confirmed" });
const person = (at: number, p: Partial<WorldPerson> = {}): WorldPerson => ({
  visible: true, since_ms: T(0), last_seen_ms: at, count: 1, room: "living", room_label: "거실", position: null, near: [], holding: [], position_ms: null,
  answered_ms: at, facts: {}, ...p,
});
const cup = (at: number, facts: WorldObject["facts"]): WorldObject => ({
  id: "cup_2", cls: "cup", position: null, surface: null, surface_label: null, room: "living", error_m: null, status: "present", first_seen_ms: T(0), last_seen_ms: at,
  last_in_view_ms: at, facts, answered_ms: at, devices: [], closer_hold: false, followed_by: null,
} as WorldObject);
/** 사진 한 장의 VLM 답이 든 집 상태(serial = 사진 차례). */
const photo = (sec: number, p: Partial<WorldPerson>, objects: WorldObject[] = []): WorldView => ({
  at_ms: T(sec) + 300, objects, fixtures: [], devices: [], eye: null, frame_ms: T(sec), vlm_missing: 0, yolo_missing: 0, person: person(T(sec), p),
  household_photo: { id: "p" + sec, at_ms: T(sec), serial: sec + 1, proof: null },
} as unknown as WorldView);
const drinking = (sec: number) => photo(sec, { holding: ["cup_2"] }, [cup(T(sec), {
  place: fact("in_hand", T(0), T(sec)), contents: fact("has_contents", T(0), T(sec)), contact: fact("drinking_from", T(0), T(sec)),
})]);
const left = (sec: number) => photo(sec, { visible: false, since_ms: T(4), vacant: { since_ms: T(4) } } as Partial<WorldPerson>, [cup(T(sec), { place: fact("on_table", T(4), T(sec)) })]);

const lists: PickLists = { states: [...STATES], triggers: Object.entries(CAMERA_TRIGGERS).map(([name, rule]) => ({ name, rule })) };
/** 슬라이드 사용자 FSM 예(음수 중, 타이머 10초). */
const FSM: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 10, next: [
    { on: ["person disappeared"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["person appeared", "sat down(chair)"], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    { on: ["tv on"], to: "watching_tv ongoing" },
  ] },
  { id: "drinking done", next: [] },
  { id: "watching_tv ongoing", next: [] },
  { id: "watching_tv done", next: [] },
] };
const say = (state: string, trigger: string, evidence?: Record<string, string>) => JSON.stringify({ observation: "-", reasoning: "-", state, trigger, ...(evidence ? { evidence } : {}) });
/** 정해 둔 답을 차례로 돌려주고 받은 지시문을 남기는 가짜 LLM. */
const scripted = (answers: string[]) => {
  const seen: LlmMessage[][] = [];
  return { seen, complete: async (m: LlmMessage[]) => { seen.push(m); return answers.shift() ?? say("unknown", "none"); } };
};
const userText = (m: LlmMessage[]) => {
  const c = m[1]!.content;
  return typeof c === "string" ? c : c.map((x) => ("text" in x ? x.text : "")).join("");
};

describe("사용자 FSM 판단 노드", () => {
  it("judges YOLO keywords without a scene photo and keeps heard speech in the observation", async () => {
    const bus = new MemoryBus(), epoch = { boot: "test", home: "yolo-test#1" };
    const clock = new VirtualClock(T(5));
    const perception = new BusNode({ name: "perception", bus, epoch, clock, log: () => {} });
    const llm = scripted([say("drinking ongoing", "none")]);
    const live = await startUserFsmNode({ bus, epoch, clock, llm, lists, fsm: () => FSM, offsetMinutes: OFFSET,
      log: () => {}, lang: "en", keywordSource: "yolo" });
    await perception.prepare();
    for (const n of [perception, live.mirror.node]) n.start();
    try {
      live.judge.photo(drinking(2));
      await live.judge.idle();
      expect(llm.seen).toHaveLength(0);
      const text = "10:00:03 사람이 말함: 「테스트」\n10:00:04 start {person}{living}\n[ongoing] {tv_1}{turned_on}{living} since 10:00:04 (0s)";
      await perception.publish("/perception/keywords", { at_ms: 4000, epoch_ms: T(4), captured_ms: T(4),
        source: "yolo", session: "08c64af9-e2a4-4b79-a32d-8931d1c66b13", text });
      await expect.poll(() => llm.seen.length).toBe(1);
      const input = userText(llm.seen[0]!);
      expect(input.replace(/^\(new\) /gm, "").endsWith(text)).toBe(true);
    } finally {
      live.judge.stop();
      await Promise.all([perception.stop(), live.mirror.node.stop()]);
      await bus.close();
    }
  });

  it("ignores a late picker response from before a capture session changed", async () => {
    const out: Body<"/userfsm/happened">[] = [];
    let finish = (_answer: string) => {};
    const pending = new Promise<string>(resolve => { finish = resolve; });
    const judge = new UserFsmJudge({ llm: { complete: () => pending }, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en",
      keywordSource: "yolo", publish: b => out.push(b) });
    const old = { at_ms: 4000, epoch_ms: T(4), captured_ms: T(4), source: "yolo" as const,
      session: "08c64af9-e2a4-4b79-a32d-8931d1c66b13", text: "10:00:04 start {person}{living}" };
    judge.keywordSessionChanged(old.session);
    judge.keywords(old);
    judge.keywordSessionChanged("d6cd7bb9-3c6e-4c8b-a054-ae2096aa51b7");
    finish(say("drinking ongoing", "none"));
    await judge.idle();
    judge.keywords(old);
    await judge.idle();
    expect(out).toEqual([]);
    judge.stop();
  });

  it("VLM 답마다 판단 글로 묻고: 사람 사라짐 → 타이머 → Timeout → 「clear cup」 행동", async () => {
    const llm = scripted([
      say("drinking ongoing", "none"), say("drinking ongoing", "none"),
      say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" }),
    ]);
    const out: Body<"/userfsm/happened">[] = [];
    // 시계를 당기지 않으면 타이머 끝 알람이 울리지 않아 Timeout은 T(14) 사진 판단과 함께 나온다
    const judge = new UserFsmJudge({ llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en", clock: new VirtualClock(T(0)), publish: (b) => out.push(b) });
    for (const v of [drinking(0), drinking(2), left(4), left(6), left(8), left(10), left(12), left(14)]) {
      judge.photo(v);
      judge.photo(v);           // 같은 사진(250ms 다시 냄)은 다시 판단하지 않는다
      await judge.idle();
    }
    expect(llm.seen).toHaveLength(8);
    // 판단 글은 KeywordGraph가 쓴 줄이고, 지시문은 영어판이다(결정 4-3)
    expect(userText(llm.seen[2]!)).toContain("[Current state] drinking ongoing");
    expect(userText(llm.seen[2]!)).toMatch(/\(new\) 10:00:04 start \{person\}\{not_visible\}$/m);
    expect(out.map((b) => b.observed_ms)).toEqual([0, 2, 4, 6, 8, 10, 12, 14].map(T));
    const happened = out.flatMap((b) => b.happened);
    expect(happened).toContainEqual({ t: T(4), kind: "timer_start", trigger: "person disappeared" });
    expect(happened).toContainEqual({ t: T(14), kind: "action", trigger: "Timeout", action: "clear cup" });
    expect(out[2]).toMatchObject({ trigger: "person disappeared", evidence: { class: "person", attribute: "place", to: "not_visible" }, state: "drinking ongoing", rejected: [] });
    expect(out.at(-1)).toMatchObject({ state: "drinking done" });
    expect(happened.filter((h) => h.kind === "action")).toHaveLength(1);
    // 판단 뒤 세는 중인 타이머가 끝날 시각(화면의 남은 초): 사람 사라짐(4초) + 10초, Timeout 뒤에는 없다
    expect(out.map((b) => b.timer_end_ms ?? null)).toEqual([null, null, T(14), T(14), T(14), T(14), T(14), null]);
  });

  // 실제 08: 타이머가 42.7초에 끝났는데 Timeout은 다음 사진(44.3초) 판단이 끝난 47.5초에야 나가 첫 명령이 49.9초였다(기대 6절: 43초 첫 단계)
  it("세는 중인 타이머는 끝나는 때 다음 사진 판단을 기다리지 않고 그 시각의 Timeout 행동을 낸다", async () => {
    const llm = scripted([
      say("drinking ongoing", "none"), say("drinking ongoing", "none"),
      say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" }),
    ]);
    const clock = new VirtualClock(T(0));
    const out: Body<"/userfsm/happened">[] = [];
    const judge = new UserFsmJudge({ llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en", clock, publish: (b) => out.push(b) });
    for (const v of [drinking(0), drinking(2), left(4)]) {
      clock.set(v.household_photo!.at_ms);
      judge.photo(v);
      await judge.idle();
    }
    expect(out.at(-1)).toMatchObject({ timer_end_ms: T(14) });
    await clock.advanceTo(T(13_999 / 1000));
    expect(out).toHaveLength(3);
    await clock.advanceTo(T(14));
    expect(out).toHaveLength(4);
    expect(out[3]).toMatchObject({ observed_ms: T(14), trigger: "Timeout", rejected: [], state: "drinking done" });
    expect(out[3]!.happened).toContainEqual({ t: T(14), kind: "action", trigger: "Timeout", action: "clear cup" });
    expect(out[3]!.timer_end_ms).toBeUndefined();
    // 다음 사진 판단은 같은 Timeout을 다시 내지 않는다
    clock.set(T(16));
    judge.photo(left(16));
    await judge.idle();
    expect(out.flatMap((b) => b.happened).filter((h) => h.kind === "action")).toHaveLength(1);
  });

  // 타이머 끝 전 사진의 판단이 끝 뒤에 끝나면 그 사진의 Trigger(앉음 · 나타남 = Stop_Timer)가 Timeout보다 먼저다(사진 시각 순서)
  it("타이머 끝 전에 찍은 사진의 판단이 도는 중이면 알람은 그 판단 뒤로 미루고, 그 사진이 타이머를 멈추면 Timeout을 내지 않는다", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const answers = [
      say("drinking ongoing", "none"), say("drinking ongoing", "none"),
      say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" }),
      say("drinking ongoing", "person appeared", { class: "person", attribute: "place", from: "not_visible", to: "living" }),
    ];
    let calls = 0;
    const llm = { complete: async () => { calls += 1; if (calls === 4) await slow; return answers.shift() ?? say("unknown", "none"); } };
    const clock = new VirtualClock(T(0));
    const out: Body<"/userfsm/happened">[] = [];
    const judge = new UserFsmJudge({ llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en", clock, publish: (b) => out.push(b) });
    for (const v of [drinking(0), drinking(2), left(4)]) {
      clock.set(v.household_photo!.at_ms);
      judge.photo(v);
      await judge.idle();
    }
    clock.set(T(13));
    judge.photo(photo(13, { since_ms: T(13) }, [cup(T(13), { place: fact("on_table", T(4), T(13)) })]));
    await clock.advanceTo(T(14));
    expect(out).toHaveLength(3);
    release();
    await judge.idle();
    await clock.advanceTo(T(20));
    const happened = out.flatMap((b) => b.happened);
    expect(happened.map((h) => h.kind).filter((k) => k.startsWith("timer"))).toEqual(["timer_start", "timer_stop"]);
    expect(happened.filter((h) => h.kind === "action")).toEqual([]);
  });

  it("09 녹화 TV 신호(/device/changes, 녹화 읽기)는 「tv on」 가전 Trigger로 runner에 들어간다", async () => {
    // 신호를 읽은 시각(관찰 시각)은 시계에서 온다: 실제 시계면 T(40) 사진 뒤가 되는 날(40 뒤)부터 Trigger가 사진보다 늦어 실패했다.
    // Date만 가짜로 두고(대기용 setTimeout은 진짜) 사진 T(2)와 T(40) 사이에서 읽는다
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T(0));
    const TV = "tv_living";
    const CLIP = "sha256:" + "a".repeat(64);
    let at = { ref: CLIP, offsetMs: 37_800 };
    const inner = MemoryHub.fromTwin(loadTwin(undefined, { home: "apartment" }));
    const hub = new SignalHub(inner, { [TV]: { kind: "relay", deviceId: TV } });
    const link = new RelayLink({ client: new RecordedRelay(recordedSignals({ source: CLIP, signals: [{ device: TV, power: "on", offsetMs: 37_867, frame: 1136, seen: "리모컨" }] }), () => at),
      world: inner, pairs: { [TV]: TV }, pollMs: 0 });
    hub.setRelay(link);
    const change = (initial = false): Body<"/device/changes"> => {
      const state = hub.get(TV)!;
      return { id: TV, state, note: { source: hub.powerSource(state), ...(hub.powerStamp(TV) ? { power: hub.powerStamp(TV) } : {}), kind: "tv", ...(initial ? { initial: true } : {}) } } as Body<"/device/changes">;
    };

    const bus = new MemoryBus(), epoch = { boot: "test", home: "apartment#1" };
    const world = new BusNode({ name: "world", bus, epoch, log: () => {} });
    const devices = new BusNode({ name: "devices", bus, epoch, log: () => {} });
    const seen: Body<"/userfsm/happened">[] = [];
    const reader = new BusNode({ name: "act", bus, epoch, log: () => {} });
    reader.on("/userfsm/happened", (b) => { seen.push(b); });
    const llm = scripted([say("drinking ongoing", "none"), say("drinking ongoing", "none"), say("unknown", "none")]);
    const node = await startUserFsmNode({ bus, epoch, log: () => {}, llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en" });
    for (const n of [world, devices, reader]) await n.prepare();
    for (const n of [world, devices, reader, node.mirror.node]) n.start();
    /** 집 상태 노드처럼 한 판본을 내고, 판단 노드가 그 판본을 받아 판단을 마칠 때까지 기다린다(실제 사진은 2초 간격이라 앞 판본을 덮지 않는다). */
    const state = async (rev: number, view: WorldView) => {
      await world.publish("/world/state", { rev, view });
      for (let i = 0; i < 200 && node.mirror.rev() !== rev; i++) await new Promise((r) => setTimeout(r, 5));
      expect(node.mirror.rev()).toBe(rev);
      await node.judge.idle();
    };
    try {
      await devices.publish("/device/changes", change(true));          // 시작 상태는 Trigger가 아니다
      await state(1, drinking(0));
      await state(2, drinking(2));
      at = { ref: CLIP, offsetMs: 38_300 };
      vi.setSystemTime(T(38));
      await link.refresh(TV);
      await devices.publish("/device/changes", change());
      await new Promise((r) => setTimeout(r, 30));
      await state(3, photo(40, {}));
      await new Promise((r) => setTimeout(r, 30));
      const happened = seen.flatMap((b) => b.happened);
      const observed = observedPower(change())!.observed;
      expect(happened.filter((h) => h.trigger === "tv on")).toEqual([
        { t: observed, kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
      ]);
      expect(seen.at(-1)).toMatchObject({ state: "watching_tv ongoing" });
      // 시작 상태(꺼짐)는 Trigger가 아니다
      expect(happened.filter((h) => h.trigger === "tv off")).toEqual([]);
    } finally {
      for (const n of [world, devices, reader, node.mirror.node]) await n.stop();
      await bus.close();
      vi.useRealTimers();
    }
  });

  it.each([true, false])("accepts recorded capture times through the bus independently of arrival order (power delivered first: %s)", async (powerFirst) => {
    const bus = new MemoryBus(), epoch = { boot: "test", home: "apartment#2" };
    const clock = new VirtualClock(T(0));
    const world = new BusNode({ name: "world", bus, epoch, clock, log: () => {} });
    const devices = new BusNode({ name: "devices", bus, epoch, clock, log: () => {} });
    const fsm = structuredClone(FSM);
    fsm.states[0]!.next[3] = WATCH_EDGE;
    const llm = scripted([say("drinking ongoing", "none"), say("drinking ongoing", "none"),
      say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" })]);
    const seen: Body<"/userfsm/happened">[] = [];
    const reader = new BusNode({ name: "brain", bus, epoch, clock, log: () => {} });
    reader.on("/userfsm/happened", b => { seen.push(b); });
    const node = await startUserFsmNode({ bus, epoch, clock, log: () => {}, llm, lists, fsm: () => fsm, offsetMinutes: OFFSET });
    const state = async (rev: number, view: WorldView) => {
      await world.publish("/world/state", { rev, view });
      await vi.waitFor(() => expect(node.mirror.rev()).toBe(rev));
      await node.judge.idle();
    };
    const photoAt = T(8.1), powerAt = T(8.5);
    const shot = { id: "viewing-photo", serial: 9, at_ms: photoAt, proof: null,
      sofa_viewing: { kind: "watching", person_id: "person", device_id: "tv_living" } } satisfies NonNullable<WorldView["household_photo"]>;
    const photograph = () => world.publish("/world/household_photo", { photo: shot });
    const power = () => {
      const at = new Date(powerAt).toISOString();
      return devices.publish("/device/changes", { id: "tv_living", state: { id: "tv_living", online: true,
        twin: { power: "on" }, matter: {}, updatedAt: at, readback: { source: "relay", deviceId: "tv_living", at } },
        note: { source: "relay", kind: "tv", power: { power: "on", command_id: null, generation: 1 } } });
    };
    try {
      for (const n of [world, devices, reader]) await n.prepare();
      for (const n of [world, devices, reader, node.mirror.node]) n.start();
      await state(1, drinking(0));
      await state(2, drinking(2));
      await state(3, left(4));
      await vi.waitFor(() => expect(seen.at(-1)?.timer_end_ms).toBe(T(14)));
      if (powerFirst) await power();
      await photograph();
      if (!powerFirst) await power();
      await vi.waitFor(() => expect(seen).toHaveLength(3));
      await state(4, { ...photo(8.1, {}), household_photo: shot });
      await vi.waitFor(() => expect(seen).toHaveLength(4));
      expect(seen.at(-1)?.sofa_viewing?.observation).toEqual(shot.sofa_viewing);
      expect(seen.at(-1)?.timer_end_ms).toBe(T(14));
      await state(5, photo(9, {}));
      await vi.waitFor(() => expect(seen).toHaveLength(5));
      const last = seen.at(-1)!;
      expect(last.timer_end_ms).toBeUndefined();
      expect(last.happened.filter(h => h.kind === "timer_stop" || h.kind === "action")).toMatchObject([
        { t: powerAt, kind: "timer_stop", viewing: { power_on_ms: powerAt, watching_ms: photoAt } },
        { t: powerAt, kind: "action", action: "clear cup", viewing: { device_id: "tv_living" } },
      ]);
    } finally {
      node.judge.stop();
      for (const n of [world, devices, reader, node.mirror.node]) await n.stop();
      await bus.close();
    }
  });

  it("여러 활동: 활동마다 말한 상태로 맞추고, 켜진 활동·말한 상태들·활동마다 타이머 끝을 내며, 다음 판단의 [Current state]에 켜진 상태들을 적는다", async () => {
    const two = JSON.stringify({ observation: "-", reasoning: "-", state: ["drinking ongoing", "watching_tv ongoing"], trigger: "none" });
    const llm = scripted([two, two, say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" })]);
    const out: Body<"/userfsm/happened">[] = [];
    // 「음수 중 → 시청 중」 화살표(tv on)가 있으면 맞추지 않고 그 Trigger를 기다린다(main): 맞추기로 두 활동을 켜려고 그 화살표를 뺀다
    const fsm: UserFsm = { states: FSM.states.map((s) => (s.id === "drinking ongoing" ? { ...s, next: s.next.filter((e) => !e.on.includes("tv on")) } : s)) };
    const judge = new UserFsmJudge({ llm, lists, fsm: () => fsm, offsetMinutes: OFFSET, lang: "en", clock: new VirtualClock(T(0)), publish: (b) => out.push(b) });
    for (const v of [drinking(0), drinking(2), left(4)]) { judge.photo(v); await judge.idle(); }
    expect(out[1]).toMatchObject({ said_states: ["drinking ongoing", "watching_tv ongoing"], state: "watching_tv ongoing",
      activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } });
    expect(out[1]!.said).toBeUndefined();
    expect(out[1]!.happened).toEqual([
      { t: T(2), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" },
      { t: T(2), kind: "align", trigger: "align", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
    ]);
    expect(userText(llm.seen[2]!)).toContain("[Current state] drinking ongoing, watching_tv ongoing");
    expect(out[2]!.happened).toContainEqual({ t: T(4), kind: "timer_start", trigger: "person disappeared", activity: "drinking" });
    expect(out[2]).toMatchObject({ timer_end_ms: T(14), timer_ends: { drinking: T(14) } });
  });
});

describe("가전 Trigger", () => {
  /** 신호 상태로 읽은 TV 전원 바뀜(관찰 시각 = 읽은 시각). */
  const tv = (power: "on" | "off", sec: number, o: { initial?: boolean; source?: string; kind?: string } = {}) => ({
    id: "tv_living", state: { twin: { power }, updatedAt: new Date(T(sec)).toISOString() },
    note: { source: o.source ?? "relay", power: { power, generation: 1, command_id: null }, kind: o.kind ?? "tv", ...(o.initial ? { initial: true } : {}) },
  }) as unknown as Body<"/device/changes">;

  it("시작 상태와 같은 전원 다시 냄은 Trigger가 아니고, 바뀐 전원만 그 관찰 시각의 「tv on」·「tv off」다", () => {
    const a = new ApplianceTriggers();
    expect(a.from(tv("on", 0, { initial: true }))).toEqual({ trigger: "tv on", t: T(0), deviceId: "tv_living", initial: true });
    expect(a.from(tv("on", 1))).toBeNull();
    expect(a.from(tv("off", 2))).toEqual({ trigger: "tv off", t: T(2), deviceId: "tv_living" });
    expect(a.from(tv("on", 3))).toEqual({ trigger: "tv on", t: T(3), deviceId: "tv_living" });
  });

  it("a delayed read does not hide the next real power transition", () => {
    const a = new ApplianceTriggers();
    a.from(tv("on", 2));
    a.from(tv("off", 1));
    expect(a.from(tv("off", 3))).toEqual({ trigger: "tv off", t: T(3), deviceId: "tv_living" });
  });

  it("다른 가전 종류는 TV Trigger가 아니다", () => {
    const a = new ApplianceTriggers();
    expect(a.from(tv("on", 0, { kind: "light" }))).toBeNull();
    expect(a.from(tv("off", 1, { kind: "light" }))).toBeNull();
  });
});

describe("녹화 판단 답 다시 쓰기", () => {
  const messages = (clock: string, line: string): LlmMessage[] => [
    { role: "system", content: "pick" },
    { role: "user", content: [{ type: "text", text: `[Current state] idle\n[Observation]\n${clock} start ${line}\n[ongoing] ${line} since ${clock} (0s)` }] },
  ];

  it("열쇠는 녹화 자리와 사진 시각에 대한 상대 시각으로 본 지시문이다: 재생 시각이 달라도 같은 장면이면 같은 열쇠", () => {
    const a = judgmentKey(messages("10:00:04", "{person}{left_seat}{living}"), { offsetMs: 4000, atMs: T(4) }, OFFSET);
    const later = judgmentKey(messages("11:30:04", "{person}{left_seat}{living}"), { offsetMs: 4000, atMs: T(4) + 90 * 60_000 }, OFFSET);
    const otherLine = judgmentKey(messages("10:00:04", "{person}{sitting_on}{sofa}"), { offsetMs: 4000, atMs: T(4) }, OFFSET);
    const otherGap = judgmentKey(messages("10:00:02", "{person}{left_seat}{living}"), { offsetMs: 4000, atMs: T(4) }, OFFSET);
    const otherSpot = judgmentKey(messages("10:00:04", "{person}{left_seat}{living}"), { offsetMs: 6000, atMs: T(4) }, OFFSET);
    expect(later).toBe(a);
    expect(new Set([a, otherLine, otherGap, otherSpot]).size).toBe(4);
  });

  it("녹화는 처음에 LLM 답을 저장하고, 다시 재생하면 LLM을 부르지 않고 같은 답을 쓴다. 실시간(녹화 자리 없음)은 저장하지 않는다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judgments-"));
    try {
      const CLIP = "a".repeat(64) + ".mp4";
      const play = async (shiftMs: number, recorded: boolean, answers: string[]) => {
        const llm = scripted(answers);
        const out: Body<"/userfsm/happened">[] = [];
        const judge = new UserFsmJudge({ llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en", publish: (b) => out.push(b),
          recording: recorded ? { store: new JudgmentFiles(dir), at: (ms) => ({ ref: CLIP, offsetMs: ms - shiftMs - T(0) }) } : undefined });
        const shift = (v: WorldView): WorldView => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "number" && x > T(-100) ? x + shiftMs : x));
        for (const v of [drinking(0), drinking(2), left(4)]) { judge.photo(shift(v)); await judge.idle(); }
        return { llm, out };
      };
      const first = await play(0, true, [say("drinking ongoing", "none"), say("drinking ongoing", "none"), say("unknown", "person disappeared")]);
      expect(first.llm.seen).toHaveLength(3);
      const saved = readFileSync(join(dir, CLIP.slice(0, -4), "judgments.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(saved.map((s) => s.offsetMs)).toEqual([0, 2000, 4000]);
      // 한 시간 뒤 다시 재생: 판단 글의 시각은 달라도 같은 장면 → LLM을 부르지 않는다
      const again = await play(3_600_000, true, []);
      expect(again.llm.seen).toHaveLength(0);
      expect(again.out.map((b) => [b.trigger, b.state])).toEqual(first.out.map((b) => [b.trigger, b.state]));
      expect(again.out.flatMap((b) => b.happened).map((h) => h.kind)).toEqual(first.out.flatMap((b) => b.happened).map((h) => h.kind));
      // 실시간은 늘 묻고 저장하지 않는다
      const live = await play(7_200_000, false, [say("drinking ongoing", "none"), say("drinking ongoing", "none"), say("unknown", "person disappeared")]);
      expect(live.llm.seen).toHaveLength(3);
      expect(readFileSync(join(dir, CLIP.slice(0, -4), "judgments.jsonl"), "utf8").trim().split("\n")).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

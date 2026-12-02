// 사용자 결정 12-02 「4번」(기획서 #15·3.3·3.4): 사용자 FSM이 자리 떠남(cup_left) 화살표를 탈 때 그 컵의 컵 치우기 계획 하나를 미리 만든다.
// 런타임은 그 전이를 표시하고(cup.prepare), 서버 수동 컵 쪽은 그 표시를 보고 실행 추적에 한 번 부르고, 표시가 풀리면(다시 씀) 버리게 한다.
import { describe, expect, it } from "vitest";
import type { DecisionRecord } from "../src/contract/events.js";
import type { ManualFsm, ManualObservation, ManualRuntime, ManualSignal } from "../src/contract/manual-learning.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import { advance, basePolicy, idle } from "../src/brain/manual/runtime.js";
import { ManualCupFeed } from "../src/server/home/manual-cup.js";
import type { HomeCore } from "../src/server/home/core.js";

/** 시연 V2: 자리 떠남이면 바로 판단. */
const V2: ManualFsm = { states: ["drinking", "drink_ended"], edges: [{ from: "drinking", to: "drink_ended", signals: ["cup_left"], action: "consider_cup_cleanup" }] };
/** 시연 V3(PPT #15 모양): 자리 떠남이면 타이머, TV 시청이면 판단, 다시 쓰면 타이머 멈춤. */
const V3: ManualFsm = { states: ["drinking", "drink_ended", "watching", "watch_ended"], edges: [
  { from: "drinking", to: "drinking", signals: ["cup_left"], action: "start_timer", delayMs: 34_672 },
  { from: "drinking", to: "watching", signals: ["watching"], action: "consider_cup_cleanup" },
  { from: "drinking", to: "drinking", signals: ["cup_reused"], action: "stop_timer" },
] };
/** 자리 떠남 화살표가 없는 판본(V1처럼 TV만 배운 때). */
const NO_CUP: ManualFsm = { states: ["drinking", "drink_ended"], edges: [] };

const seen = (signal: ManualSignal, at: number, actor: ManualObservation["actor"] = "resident"): ManualObservation => ({
  signal, target: "cup_1", actor, scene: "clip", atMs: at, evidence: { ref: "clip", offsetMs: at, medium: "video" },
});
const play = (fsm: ManualFsm, signals: readonly (readonly [ManualSignal, ManualObservation["actor"]?])[]): ManualRuntime =>
  signals.reduce((r, [signal, actor], i) => advance(r, fsm, basePolicy(), seen(signal, (i + 1) * 1000, actor), "run"), idle());
const LEAVE = [["drinking"], ["cup_on_table"], ["cup_left"]] as const;

describe("사용자 FSM 런타임: 자리 떠남 화살표를 탄 관찰에 계획 준비 표시", () => {
  it.each([["V2", V2], ["V3", V3]] as const)("%s: 자리 떠남 화살표를 타면 그 떠남 관찰이 준비 표시가 된다(화살표 행동과 상관없음)", (_, fsm) => {
    const r = play(fsm, LEAVE);
    expect(r.cup?.left).toBe(true);
    expect(r.cup?.prepare).toBe(r.cup?.leftEvidence);
    expect(r.cup?.prepare).toBeTruthy();
  });

  it("자리 떠남 화살표가 없는 판본은 표시하지 않는다", () => {
    const r = play(NO_CUP, LEAVE);
    expect(r.cup?.left).toBe(true);
    expect(r.cup?.prepare).toBeUndefined();
  });

  it("같은 떠남이 또 와도 처음 떠남 표시를 그대로 둔다", () => {
    const first = play(V3, LEAVE);
    const again = advance(first, V3, basePolicy(), seen("cup_left", 9000), "run");
    expect(again.cup?.prepare).toBe(first.cup?.prepare);
  });

  it.each([
    ["타이머 중 다시 씀", [["cup_reused"]]],
    ["떠난 컵을 다시 마심", [["drinking"]]],
    ["사용자가 그 컵을 들고 감", [["cup_carried_by_resident"]]],
  ] as const)("cup.left가 풀리면 표시도 지운다: %s", (_, after) => {
    const r = play(V3, [...LEAVE, ...after]);
    expect(r.cup?.left).toBe(false);
    expect(r.cup?.prepare).toBeUndefined();
  });

  it("컵 안 확인 중 시연자가 그 컵을 들면(04 performerHeld) 떠난 컵으로 남아 표시도 남는다", () => {
    const r = play(V2, [...LEAVE, ["cup_carried", "performer"]]);
    expect(r.cup).toMatchObject({ left: true, performerHeld: true });
    expect(r.cup?.prepare).toBe(r.cup?.leftEvidence);
  });
});

describe("서버 수동 컵: 준비 표시를 보고 실행 추적에 컵 치우기 계획 준비를 한 번 부른다", () => {
  const episode = "[\"clip\",1000,\"cup_1\",\"drinking\"]";
  const left = "[\"clip\",3000,\"cup_1\",\"cup_left\"]";
  const cupOn = (o: Partial<WorldObject> = {}) => ({
    objects: [{ id: "cup_1", cls: "cup", status: "present", surface: "dining", last_seen_ms: 4000, followed_by: null,
      facts: { place: { value: "on_table", certainty: "confirmed", at_ms: 4000, since_ms: 3000 } }, ...o }],
    person: { visible: false, count: 0, holding: [] },
  }) as unknown as WorldView;
  function fixture(cup: Partial<NonNullable<ManualRuntime["cup"]>> | null, o: { live?: boolean; accepts?: boolean } = {}) {
    const prepared: [DecisionRecord, string][] = [];
    let dropped = 0;
    const latest = { seq: 7, atMs: 4000, videoRun: "run-1", versions: { fsm: 3, policy: 1 },
      runtime: { current: "drinking", timer: null, tv: null, decision: null,
        cup: cup && { id: "cup_1", episode, scene: "clip", contents: "unknown", onTable: true, left: true, leftEvidence: left, nextKnown: false, pending: false, sent: false, prepare: left, ...cup } } };
    const core = {
      nowMs: () => 4100, phoneReady: true, out: {}, brainMirror: { rev: () => 1 }, mode: () => "noonchi",
      phone: { videoRun: () => o.live ? undefined : "run-1", acceptsManualActions: () => o.accepts ?? true },
      manual: { latest: () => latest, session: "s", canDispatchFrom: (key: string, run?: string) => key === left && run === "run-1" },
      goalFacts: { meal: { surfaces: ["dining"] } },
      tracker: { placed: () => new Map(), prepareManualCup: (d: DecisionRecord, surface: string) => prepared.push([d, surface]), dropManualCup: () => { dropped++; } },
    };
    const feed = new ManualCupFeed(core as unknown as HomeCore);
    return { feed, prepared, dropped: () => dropped, latest };
  }

  it("떠남 표시가 생기면 그 컵·회차의 컵 치우기 판단 기록으로 한 번 부르고(준비 때 면을 함께), 같은 표시로는 다시 부르지 않는다", () => {
    const f = fixture({});
    f.feed.dispatch(cupOn());
    f.feed.dispatch(cupOn());
    expect(f.prepared).toHaveLength(1);
    const [d, surface] = f.prepared[0]!;
    expect(surface).toBe("dining");
    expect(d).toMatchObject({ action: "컵 치우기", tasks: ["컵 치우기"], status: "valid", prediction: null,
      manualCup: { target: "cup_1", episode, policyVersion: 1, selection: "carry_cup" } });
    expect(d.manualCup?.inspectOnly).toBeUndefined();
    expect(d.id).toMatch(/^manual-[A-Za-z0-9_-]{43}$/);
  });

  it("표시가 풀리면(다시 씀) 준비한 계획을 버리게 한다", () => {
    const f = fixture({});
    f.feed.dispatch(cupOn());
    f.latest.runtime.cup = { ...f.latest.runtime.cup!, left: false, prepare: undefined } as never;
    f.feed.dispatch(cupOn());
    expect(f.dropped()).toBe(1);
    f.feed.dispatch(cupOn());
    expect(f.dropped()).toBe(1);
  });

  it.each([
    ["표시 없음", fixture({ prepare: undefined }), cupOn()],
    ["컵이 면 위가 아님(면 없음)", fixture({}), cupOn({ surface: null })],
    ["컵이 손에 있음(지난 면이 남아 있어도)", fixture({}), cupOn({ facts: { place: { value: "in_hand", certainty: "confirmed", at_ms: 4000, since_ms: 3000 } } } as Partial<WorldObject>)],
    ["식사 면이 아닌 면", fixture({}), cupOn({ surface: "sofa_table" })],
    ["재생 전환 중(수동 행동 받지 않음)", fixture({}, { accepts: false }), cupOn()],
    ["다른 실행의 떠남", fixture({}, { live: true }), cupOn()],
  ] as const)("부르지 않는다: %s", (_, f, w) => {
    f.feed.dispatch(w);
    expect(f.prepared).toEqual([]);
  });
});

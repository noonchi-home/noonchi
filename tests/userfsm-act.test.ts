// 사용자 FSM 행동 → 실행(plans/2026-12-03-switch-to-userfsm.md W2-2, plans/2026-12-03-demo-expectations.md 5절).
// 판단 한 번(/userfsm/happened 몸)의 행동 「clear cup」은 그 컵의 컵 치우기 판단 기록이 되어 기존 계획 모드·실행 추적으로 간다(컵 안 확인 없음).
// 컵 치우기 화살표가 있는 상태(음수 중)에 들어가면(마시기 시작) 그 컵의 계획을 미리 만들고, 행동 없이 그 상태를 나가면 버린다.
// 실행 중 앉음(의자) 또는 (사람, 들고 있다, 그 컵) 시작이면 남은 단계를 취소한다.
import { describe, expect, it } from "vitest";
import type { DecisionRecord } from "../src/contract/events.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import { UserFsmAct, type FsmCancel, type FsmJudgment } from "../src/brain/userfsm/exec.js";
import { fsmCupOnTable, oldManualCup } from "../src/server/home/act.js";

// Trigger 이름: src/brain/keyword/triggers.ts TRIGGER_DEFS
const LEAVE = "left seat(chair)", SIT = "sat down(chair)", SOFA = "sat down(sofa)", APPEAR = "person appeared", HOLD = "picked up cup", DRINK = "drinking started", SINK = "put cup in sink";
/** 시연 기준 V3 꼴: 음수 중 자리 떠남(의자) → 타이머, 앉음(의자)·사람 나타남 → 타이머 끔, Timeout → 컵 치우기. */
const V3: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 16, next: [
    { on: [LEAVE], action: "Start_Timer", to: "drinking ongoing" },
    { on: [SIT, APPEAR], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    { on: [SINK], to: "drinking done" },
  ] },
  { id: "drinking done", next: [{ on: [DRINK, HOLD], to: "drinking ongoing" }] },
] };

const place = (value: string) => ({ place: { value, certainty: "confirmed" as const, at_ms: 4000, since_ms: 3000 } });
const cup = (o: Partial<WorldObject> = {}): WorldObject => ({
  id: "cup_1", cls: "cup", status: "present", surface: "dining_table", surface_label: "식탁", last_seen_ms: 4000, followed_by: null,
  facts: place("on_table"), ...o,
}) as unknown as WorldObject;
const inHand = () => cup({ facts: place("in_hand") } as Partial<WorldObject>);
const worldOf = (objects: WorldObject[]): WorldView => ({
  objects, fixtures: [], person: { visible: false, count: 0, holding: [], facts: {} }, household_photo: null,
}) as unknown as WorldView;

function rig(start = "drinking done", objects: { now: WorldObject[] } = { now: [cup()] }) {
  const submitted: DecisionRecord[] = [];
  const prepared: [DecisionRecord, string][] = [];
  const cancels: FsmCancel[] = [];
  let dropped = 0;
  let t = 10_000;
  const act = new UserFsmAct({
    view: () => worldOf(objects.now), now: () => t, fsm: () => V3, version: () => 3,
    submit: (d) => submitted.push(d), prepare: (d, s) => prepared.push([d, s]), drop: () => { dropped++; }, cancel: (c) => cancels.push(c), tvOff: () => {},
  });
  const runner = new UserFsmRunner(V3);
  runner.state = start;
  /** 카메라 결과 하나를 runner에 넣고 그 판단을 실행 쪽에 낸다(node.ts가 내는 /userfsm/happened 몸과 같은 꼴). */
  const judge = (at: number, trigger: string): FsmJudgment => {
    t = at;
    const j: FsmJudgment = { observed_ms: at, trigger, happened: runner.camera({ t: at, trigger }), state: runner.state };
    act.judgment(j);
    return j;
  };
  return { act, runner, judge, submitted, prepared, cancels, objects, dropped: () => dropped };
}

describe("사용자 FSM 행동 → 컵 치우기 판단 기록", () => {
  it("Timeout 화살표의 clear cup은 식탁에 남은 그 컵의 컵 치우기 판단 기록 하나가 된다(컵 안 확인 없이 들기까지 하는 carry_cup)", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    expect(r.submitted).toEqual([]);
    const j = r.judge(37_000, "none");
    expect(j.happened).toContainEqual(expect.objectContaining({ kind: "action", action: "clear cup" }));
    expect(r.submitted).toHaveLength(1);
    const d = r.submitted[0]!;
    expect(d).toMatchObject({ action: "컵 치우기", tasks: ["컵 치우기"], status: "valid", memoryVersion: 3,
      manualCup: { target: "cup_1", selection: "carry_cup", userFsm: true } });
    expect(d.manualCup?.inspectOnly).toBeUndefined();
    expect(d.world.objects.map((o) => o.id)).toContain("cup_1");
  });

  it("서버는 사용자 FSM 컵 판단에 옛 수동 세션 검사와 컵 안 보기를 하지 않는다(옛 수동 컵 판단만 한다)", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    const d = r.submitted[0]!;
    expect(oldManualCup(d)).toBe(false);
    expect(oldManualCup({ ...d, manualCup: { target: "cup_1", episode: "e", policyVersion: 1, selection: "carry_cup" } })).toBe(true);
    const { manualCup: _cup, ...plain } = d;
    expect(oldManualCup(plain)).toBe(false);
  });

  it("같은 판단이 다시 와도(같은 행동 사건) 판단 기록을 두 번 내지 않는다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    const j = r.judge(37_000, "none");
    r.act.judgment(j);
    expect(r.submitted).toHaveLength(1);
  });

  it("치울 컵이 없으면(컵이 싱크대 안·사람 손) 판단 기록을 내지 않는다", () => {
    for (const where of ["in_sink", "in_hand"]) {
      const r = rig("drinking done", { now: [cup({ facts: place(where) } as Partial<WorldObject>)] });
      r.judge(10_000, DRINK);
      r.judge(20_000, LEAVE);
      r.judge(37_000, "none");
      expect(r.submitted).toEqual([]);
    }
  });
});

describe("미리 계획: 음수 중이 시작될 때 컵 치우기 계획", () => {
  it("마시기 시작으로 음수 중에 들어가면 손에 든 그 컵의 계획을 놓였던 식탁으로 한 번 미리 만들고, Timeout 행동은 같은 회차라 그 계획을 쓴다", () => {
    const r = rig("drinking done", { now: [inHand()] });
    r.judge(10_000, DRINK);
    expect(r.prepared).toHaveLength(1);
    const [ahead, surface] = r.prepared[0]!;
    expect(surface).toBe("dining_table");
    expect(ahead).toMatchObject({ action: "컵 치우기", manualCup: { target: "cup_1", selection: "carry_cup", userFsm: true } });
    r.objects.now = [cup()];
    r.judge(20_000, LEAVE);
    r.judge(22_000, SIT);
    r.judge(30_000, LEAVE);
    expect(r.prepared).toHaveLength(1);
    expect(r.dropped()).toBe(0);
    r.judge(47_000, "none");
    expect(r.submitted[0]!.manualCup?.episode).toBe(ahead.manualCup?.episode);
    expect(r.submitted[0]!.id).not.toBe(ahead.id);
  });

  it("처음 본 판단이 이미 음수 중이면 그때 한 번 미리 만든다", () => {
    const r = rig("drinking ongoing");
    r.judge(10_000, "none");
    r.judge(12_000, "none");
    expect(r.prepared).toHaveLength(1);
  });

  it("행동 없이 음수 중을 나가면(컵을 싱크대에 넣음) 미리 만든 계획을 버리고, 다시 들어가면 새 회차로 만든다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, SINK);
    expect(r.dropped()).toBe(1);
    r.judge(40_000, DRINK);
    expect(r.prepared).toHaveLength(2);
    expect(r.prepared[1]![0].manualCup?.episode).not.toBe(r.prepared[0]![0].manualCup?.episode);
  });

  it("계획 입력은 손에 든 그 컵을 놓였던 식탁 위에 둔다(싱크대 안·옛 수동 컵은 그대로)", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    const d = r.prepared[0]![0];
    const held = inHand();
    expect(fsmCupOnTable(d, held, 50_000).facts.place).toEqual({ value: "on_table", certainty: "confirmed", at_ms: 50_000, since_ms: 50_000 });
    expect(fsmCupOnTable(d, held, 50_000).surface).toBe("dining_table");
    const sink = cup({ facts: place("in_sink") } as Partial<WorldObject>);
    expect(fsmCupOnTable(d, sink, 50_000)).toBe(sink);
    const old = { ...d, manualCup: { target: "cup_1", episode: "e", policyVersion: 1, selection: "carry_cup" } } as DecisionRecord;
    expect(fsmCupOnTable(old, held, 50_000)).toBe(held);
  });
});

describe("실행 중 취소", () => {
  it("Timeout 뒤 다시 앉으면(앉음 의자) 남은 단계를 취소한다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    r.judge(40_000, SIT);
    expect(r.cancels).toEqual([{ kind: "sat_down" }]);
  });

  it("(사람, 들고 있다, 그 컵)이 생기면(컵을 듦) 취소한다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    r.judge(40_000, HOLD);
    expect(r.cancels).toEqual([{ kind: "picked_up" }]);
  });

  it("행동을 내기 전(타이머 중) 앉음은 취소가 아니라 타이머 끔이다. 실행 중 사람 나타남·소파에 앉음은 취소가 아니다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(22_000, SIT);
    expect(r.cancels).toEqual([]);
    r.judge(30_000, LEAVE);
    r.judge(47_000, "none");
    expect(r.submitted).toHaveLength(1);
    r.judge(49_000, APPEAR);
    r.judge(51_000, SOFA);
    expect(r.cancels).toEqual([]);
  });
});

describe("컵 치우기 밖의 행동", () => {
  const tv: UserFsm = { states: [
    { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
    { id: "watching_tv done", next: [{ on: [SOFA], action: "turn on tv", to: "watching_tv ongoing" }] },
  ] };
  const judge = (act: UserFsmAct, runner: UserFsmRunner, at: number, trigger: string) =>
    act.judgment({ observed_ms: at, trigger, happened: runner.camera({ t: at, trigger }), state: runner.state });

  it("「turn off tv」는 기존 TV 끄기 길로 한 번 보내고, 다른 행동(turn on tv)은 그 로봇 일 이름의 판단 기록이 된다", () => {
    const submitted: DecisionRecord[] = [];
    const offs: string[] = [];
    const act = new UserFsmAct({ view: () => worldOf([]), now: () => 50_000, fsm: () => tv, version: () => 2,
      submit: (d) => submitted.push(d), prepare: () => {}, drop: () => {}, cancel: () => {}, tvOff: (id) => offs.push(id) });
    const runner = new UserFsmRunner(tv);
    runner.state = "watching_tv ongoing";
    judge(act, runner, 50_000, "left seat(sofa)");
    expect(offs).toHaveLength(1);
    expect(submitted).toEqual([]);
    judge(act, runner, 60_000, SOFA);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ action: "TV 켜기", tasks: ["TV 켜기"], status: "valid", memoryVersion: 2 });
    expect(submitted[0]!.manualCup).toBeUndefined();
  });
});

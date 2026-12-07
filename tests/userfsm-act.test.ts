// 사용자 FSM 행동 → 실행.
// 판단 한 번(/userfsm/happened 몸)의 행동 「clear cup」은 그 컵의 컵 치우기 판단 기록이 되어 기존 계획 모드·실행 추적으로 간다(컵 안 확인 없음).
// 컵 치우기 화살표가 있는 상태(음수 중)에 들어가면(마시기 시작) 그 컵의 계획을 미리 만든다.
// 실행 중 앉음(의자) 또는 (사람, 들고 있다, 치우던 그 컵) 시작이면 남은 단계를 취소한다. 다른 것(병)을 들면 취소가 아니다.
// 타이머를 켜면 폰 명령 줄에 대기 알림 한 줄을 낸다.
import { describe, expect, it } from "vitest";
import type { DecisionRecord } from "../src/contract/events.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";
import { UserFsmAct, WAIT_TEXT, type FsmCancel, type FsmJudgment } from "../src/brain/userfsm/exec.js";
import { WATCH_EDGE } from "../src/brain/manual/reflection.js";
import { fsmCupOnTable, fsmPlanWorld, oldManualCup } from "../src/server/home/act.js";

// Trigger 이름: src/brain/keyword/triggers.ts TRIGGER_DEFS
function watchFromSofa(runner: UserFsmRunner, t: number): void {
  runner.observeSofa({ t, frame_id: "photo-" + t, observation: { kind: "watching", device_id: "tv_living", person_id: "person" } });
}

const LEAVE = "left seat(chair)", SIT = "sat down(chair)", SOFA = "sat down(sofa)", APPEAR = "person appeared", HOLD = "picked up cup", DRINK = "drinking started", SINK = "put cup in sink";
/** 시연 기준 V3 꼴: 음수 중 자리 떠남(의자) → 타이머, 앉음(의자)·사람 나타남 → 타이머 끔, Timeout → 컵 치우기, TV 켜짐 + 소파에서 시청 → 컵 치우기 · 시청 중. */
const V3: UserFsm = { states: [
  { id: "drinking ongoing", timerSec: 16, next: [
    { on: [LEAVE], action: "Start_Timer", to: "drinking ongoing" },
    { on: [SIT, APPEAR], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    { on: [SINK], to: "drinking done" },
    WATCH_EDGE,
  ] },
  { id: "drinking done", next: [{ on: [DRINK, HOLD], to: "drinking ongoing" }] },
  { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
  { id: "watching_tv done", next: [] },
] };

const place = (value: string) => ({ place: { value, certainty: "confirmed" as const, at_ms: 4000, since_ms: 3000 } });
const cup = (o: Partial<WorldObject> = {}): WorldObject => ({
  id: "cup_1", cls: "cup", status: "present", surface: "dining_table", surface_label: "식탁", last_seen_ms: 4000, followed_by: null,
  facts: place("on_table"), ...o,
}) as unknown as WorldObject;
const inHand = () => cup({ facts: place("in_hand") } as Partial<WorldObject>);
const worldOf = (objects: WorldObject[]): WorldView => ({
  objects, fixtures: [], devices: [], person: { visible: false, count: 0, holding: [], facts: {} }, household_photo: null,
}) as unknown as WorldView;

/** 실제 U1203t V2(03 밤 LLM이 만든 꼴): 음수 끝에도 자리 떠남(의자) / 컵 치우기 화살표가 있다. */
const V2_LOOP: UserFsm = { states: [
  { id: "drinking ongoing", next: [
    { on: [HOLD, DRINK, "put down cup", "drinking stopped"], to: "drinking ongoing" },
    { on: [LEAVE], action: "clear cup", to: "drinking done" },
    { on: [SINK], to: "drinking done" },
  ] },
  { id: "drinking done", next: [
    { on: [SIT, HOLD, DRINK], to: "drinking ongoing" },
    { on: [LEAVE], action: "clear cup", to: "drinking done" },
    { on: [SINK], to: "drinking done" },
  ] },
] };

function rig(start = "drinking done", objects: { now: WorldObject[] } = { now: [cup()] }, fsm: UserFsm = V3) {
  const submitted: DecisionRecord[] = [];
  const prepared: [DecisionRecord, string][] = [];
  const cancels: FsmCancel[] = [];
  const offs: string[] = [];
  const notices: [string, string][] = [];
  let t = 10_000;
  const act = new UserFsmAct({
    view: () => worldOf(objects.now), now: () => t, fsm: () => fsm, version: () => 3,
    submit: (d) => submitted.push(d), prepare: (d, s) => prepared.push([d, s]), cancel: (c) => cancels.push(c), tvOff: (id) => offs.push(id),
    notice: (id, text) => notices.push([id, text]),
  });
  const runner = new UserFsmRunner(fsm);
  runner.state = start;
  /** 카메라 결과 하나를 runner에 넣고 그 판단을 실행 쪽에 낸다(node.ts가 내는 /userfsm/happened 몸과 같은 꼴). */
  const judge = (at: number, trigger: string, said?: string, evidence?: Record<string, string>): FsmJudgment => {
    t = at;
    const j: FsmJudgment = { observed_ms: at, trigger, ...(evidence ? { evidence } : {}), happened: runner.camera({ t: at, trigger, ...(said ? { state: said } : {}) }), state: runner.state };
    act.judgment(j);
    return j;
  };
  /** (사람, 들고 있다, 그것) 시작: picked up cup Trigger와 그 근거. */
  const hold = (at: number, object: string) => judge(at, HOLD, undefined, { subject: "person", relation: "holding", object, change: "start" });
  return { act, runner, judge, hold, submitted, prepared, cancels, offs, notices, objects };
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

describe("컵이 면에 놓이기를 기다리는 컵 치우기", () => {
  it.each(["sofa leave", "matching TV off"])("withdraws queued TV cleanup after %s before plan dispatch", (withdrawal) => {
    const r = rig("drinking done", { now: [inHand()] });
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    watchFromSofa(r.runner, 22_000);
    r.runner.appliance({ t: 23_000, trigger: "tv on", deviceId: "tv_living" });
    r.judge(24_000, "none");
    expect(r.runner.state).toBe("watching_tv ongoing");
    expect(r.submitted).toEqual([]);
    if (withdrawal === "matching TV off") r.runner.appliance({ t: 24_500, trigger: "tv off", deviceId: "tv_living" });
    r.judge(25_000, withdrawal === "sofa leave" ? "left seat(sofa)" : "none");
    r.objects.now = [cup()];
    r.act.onWorld();
    expect(r.submitted).toEqual([]);
  });

  // 실제 07: 판단 답(녹화 재생은 저장한 답이라 곧바로 온다)이 같은 VLM 답의 「컵 식탁 위」 반영보다 0.2초 먼저 와서 컵 치우기가 버려졌다
  it("컵 치우기 행동 때 컵이 아직 면 위로 안 바뀌었으면 컵이 면에 놓인 첫 집 상태 변화 때 그 회차로 한 번 낸다", () => {
    const r = rig("drinking done", { now: [inHand()] });
    r.judge(10_000, DRINK);
    const episode = r.prepared[0]![0].manualCup?.episode;
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    expect(r.submitted).toEqual([]);
    r.objects.now = [cup()];
    r.act.onWorld();
    expect(r.submitted).toHaveLength(1);
    expect(r.submitted[0]!.manualCup).toMatchObject({ target: "cup_1", episode, userFsm: true });
    r.act.onWorld();
    r.judge(38_000, "none");
    expect(r.submitted).toHaveLength(1);
    r.hold(40_000, "cup_1");
    expect(r.cancels).toEqual([{ kind: "picked_up" }]);
  });

  it("기다리던 컵 치우기는 컵이 면에 놓이기 전에 사람이 다시 앉거나 그 컵을 들거나 다시 마시면(새 회차) 내지 않는다", () => {
    for (const back of [SIT, HOLD, DRINK]) {
      const r = rig("drinking done", { now: [inHand()] });
      r.judge(10_000, DRINK);
      r.judge(20_000, LEAVE);
      r.judge(37_000, "none");
      if (back === HOLD) r.hold(40_000, "cup_1");
      else r.judge(40_000, back);
      r.objects.now = [cup()];
      r.act.onWorld();
      r.judge(42_000, "none");
      expect(r.submitted).toEqual([]);
      expect(r.cancels).toEqual([]);
    }
  });

  it("기다리던 컵 치우기는 다른 것(병)을 들어도 그대로 낸다(시청 중: 병을 들어도 상태가 그대로)", () => {
    const r = rig("drinking done", { now: [inHand()] });
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(22_000, SOFA);
    watchFromSofa(r.runner, 22_500);
    r.runner.appliance({ t: 23_000, trigger: "tv on", deviceId: "tv_living" });
    r.judge(24_000, "none");
    expect(r.runner.state).toBe("watching_tv ongoing");
    expect(r.submitted).toEqual([]);
    r.hold(26_000, "bottle_1");
    r.objects.now = [cup()];
    r.act.onWorld();
    expect(r.submitted).toHaveLength(1);
    expect(r.cancels).toEqual([]);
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
    r.judge(47_000, "none");
    expect(r.submitted[0]!.manualCup?.episode).toBe(ahead.manualCup?.episode);
    expect(r.submitted[0]!.id).not.toBe(ahead.id);
  });

  it("음수 중에 들어갈 때 컵이 놓였던 면을 모르면(실제 04: 처음 본 컵이 손에 있음) 그 회차에서 컵이 면에 놓인 것을 본 첫 판단 때 한 번 만들고, 컵 치우기는 그 회차다", () => {
    const r = rig("drinking done", { now: [inHand()] });
    r.objects.now = [cup({ surface: null, facts: place("in_hand") } as Partial<WorldObject>)];
    r.judge(7_600, DRINK);
    r.judge(9_600, "none");
    expect(r.prepared).toHaveLength(0);
    r.objects.now = [cup()];
    r.judge(13_600, "none");
    expect(r.prepared).toHaveLength(1);
    const [ahead, surface] = r.prepared[0]!;
    expect(surface).toBe("dining_table");
    expect(ahead).toMatchObject({ action: "컵 치우기", manualCup: { target: "cup_1", userFsm: true } });
    r.judge(15_600, "none");
    expect(r.prepared).toHaveLength(1);
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    expect(r.submitted[0]!.manualCup?.episode).toBe(ahead.manualCup?.episode);
  });

  it("04(U1203u 04-1): 대기에서 31.1초 마시기 시작으로 음수 중에 들어갈 때 컵이 입에 있어 면이 지워졌어도, 12.7초에 놓였던 식탁으로 바로 미리 계획을 만든다", () => {
    const r = rig("idle", { now: [cup()] }, V2_LOOP);
    r.act.onWorld();
    r.objects.now = [cup({ surface: null, surface_label: null, facts: place("in_hand") } as Partial<WorldObject>)];
    r.act.onWorld();
    r.judge(31_100, DRINK);
    expect(r.runner.state).toBe("drinking ongoing");
    expect(r.prepared).toHaveLength(1);
    expect(r.prepared[0]![1]).toBe("dining_table");
    r.objects.now = [cup()];
    r.act.onWorld();
    r.judge(38_700, LEAVE);
    expect(r.submitted[0]!.manualCup?.episode).toBe(r.prepared[0]![0].manualCup?.episode);
    expect(r.prepared).toHaveLength(1);
  });

  it("판단 사이에 컵이 면에 놓여도 집 상태 변화(onWorld) 때 만든다(실제 04-4: 판단 간격 4초 동안 놓인 컵의 계획이 컵 치우기 판단과 같은 때 시작했다)", () => {
    const r = rig("drinking done", { now: [cup({ surface: null, facts: place("in_hand") } as Partial<WorldObject>)] });
    r.judge(34_700, HOLD);
    r.act.onWorld();
    expect(r.prepared).toHaveLength(0);
    r.objects.now = [cup()];
    r.act.onWorld();
    expect(r.prepared).toHaveLength(1);
    r.act.onWorld();
    r.judge(40_700, "none");
    expect(r.prepared).toHaveLength(1);
  });

  it("04(U1203t V2): 컵 치우기 화살표로 들어간 음수 끝에 컵 치우기 화살표가 또 있어도, 방금 낸 컵 치우기는 음수 중에서 미리 만든 계획(같은 회차)을 쓰고 새 미리 계획은 만들지 않는다", () => {
    const r = rig("drinking done", { now: [cup()] }, V2_LOOP);
    r.judge(10_000, DRINK);
    expect(r.prepared).toHaveLength(1);
    r.judge(38_000, LEAVE);
    expect(r.runner.state).toBe("drinking done");
    expect(r.submitted).toHaveLength(1);
    expect(r.submitted[0]!.manualCup?.episode).toBe(r.prepared[0]![0].manualCup?.episode);
    expect(r.prepared).toHaveLength(1);
  });

  it("04(U1203t V2): 떠날 때 컵이 손에 있어 기다리던 컵 치우기는 음수 끝에 들어가도 남고, 컵이 식탁에 놓이면 미리 만든 계획의 회차로 낸다", () => {
    const objects = { now: [cup()] };
    const r = rig("drinking done", objects, V2_LOOP);
    r.judge(10_000, DRINK);
    objects.now = [inHand()];
    r.judge(38_000, LEAVE);
    expect(r.submitted).toHaveLength(0);
    objects.now = [cup()];
    r.act.onWorld();
    expect(r.submitted).toHaveLength(1);
    expect(r.submitted[0]!.manualCup?.episode).toBe(r.prepared[0]![0].manualCup?.episode);
    expect(r.prepared).toHaveLength(1);
  });

  it("처음 본 판단이 이미 음수 중이면 그때 한 번 미리 만든다", () => {
    const r = rig("drinking ongoing");
    r.judge(10_000, "none");
    r.judge(12_000, "none");
    expect(r.prepared).toHaveLength(1);
  });

  it("음수 중을 나갔다가(컵을 싱크대에 넣음) 다시 들어가면 새 회차로 다시 만든다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, SINK);
    expect(r.prepared).toHaveLength(1);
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

  it("04(U1203u 04-4): 녹화 모드에서 컵을 들어 면 값이 지워져도 미리 계획 입력의 컵은 마지막으로 놓였던 식탁 위다(35.2초 계획이 컵을 손에 든 것으로 보고 집기를 빼 버림)", () => {
    const r = rig("idle", { now: [cup({ surface: "dining_table_978b20c7", surface_label: "거실·복도 식탁" } as Partial<WorldObject>)] }, V2_LOOP);
    r.act.onWorld();
    const held = cup({ surface: null, surface_label: null, facts: place("in_hand") } as Partial<WorldObject>);
    r.objects.now = [held];
    r.act.onWorld();
    r.judge(31_200, DRINK);
    const d = r.prepared[0]![0];
    const planned = fsmCupOnTable(d, held, 35_200, r.act.placedSurface("cup_1"));
    expect(planned.facts.place?.value).toBe("on_table");
    expect(planned.surface).toBe("dining_table_978b20c7");
    expect(planned.surface_label).toBe("거실·복도 식탁");
  });

  it("04(U1203u 04-6): 미리 계획 입력에서 식탁 위로 둔 컵은 사람이 든 물건에서도 빠진다(사람 줄 「든 물건 cup_1」 때문에 계획 모드가 집기를 빼 버림). 다른 든 물건은 그대로", () => {
    const r = rig("idle", { now: [cup({ surface: "dining_table_978b20c7", surface_label: "거실·복도 식탁" } as Partial<WorldObject>)] }, V2_LOOP);
    r.act.onWorld();
    const held = cup({ surface: null, surface_label: null, facts: place("in_hand") } as Partial<WorldObject>);
    r.objects.now = [held];
    r.act.onWorld();
    r.judge(31_200, DRINK);
    const d = r.prepared[0]![0];
    const holdingFact = { value: "holding_object", certainty: "confirmed" as const, at_ms: 35_000, since_ms: 31_700 };
    const person = (holding: string[]) => ({ visible: true, count: 1, holding, facts: { holding: holdingFact } });
    const world = { ...worldOf([held]), person: person(["cup_1"]) } as unknown as WorldView;
    const planned = fsmPlanWorld(d, world, 35_400, (id) => r.act.placedSurface(id));
    expect(planned.objects[0]!.facts.place?.value).toBe("on_table");
    expect(planned.person.holding).toEqual([]);
    expect(planned.person.facts.holding).toBeUndefined();
    const two = fsmPlanWorld(d, { ...world, person: person(["cup_1", "bottle_1"]) } as unknown as WorldView, 35_400, (id) => r.act.placedSurface(id));
    expect(two.person.holding).toEqual(["bottle_1"]);
    expect(two.person.facts.holding).toEqual(holdingFact);
  });
});

describe("하루 한 흐름", () => {
  it("09: 27초 떠남(타이머) → 37초 소파에서 시청 → 37.9초 TV 켜짐이면 Timeout을 기다리지 않고 미리 만든 계획(같은 회차)으로 컵 치우기 → 시청 중. 소파를 떠나면 TV를 끈다", () => {
    const r = rig("drinking done", { now: [inHand()] });
    r.judge(20_000, DRINK);
    const ahead = r.prepared[0]![0];
    r.objects.now = [cup()];
    r.judge(27_000, LEAVE);
    r.judge(37_000, SOFA);
    expect(r.submitted).toEqual([]);
    r.runner.appliance({ t: 37_900, trigger: "tv on", deviceId: "tv_living" });
    r.judge(38_000, "none");
    expect(r.submitted).toEqual([]);
    expect(r.runner.timerEnd()).toBe(43_000);
    watchFromSofa(r.runner, 38_100);
    r.judge(38_200, "none");
    expect(r.runner.timerEnd()).toBeNull();
    expect(r.runner.state).toBe("watching_tv ongoing");
    expect(r.submitted).toHaveLength(1);
    expect(r.submitted[0]).toMatchObject({ action: "컵 치우기", textSent: "drinking ongoing · TV power on + watching TV from the sofa → clear cup",
      manualCup: { target: "cup_1", episode: ahead.manualCup!.episode, userFsm: true } });
    r.judge(44_000, "none");
    expect(r.submitted).toHaveLength(1);
    expect(r.prepared).toHaveLength(1);
    r.judge(50_000, "person disappeared");
    expect(r.cancels).toEqual([]);
    r.judge(99_000, "left seat(sofa)");
    expect(r.offs).toHaveLength(1);
  });

  it("08: 27초 떠남 → 43초 컵 치우기 → 45초 나타남은 취소가 아니고 → 52초 sat down(chair)에서 취소한다", () => {
    const r = rig();
    r.judge(20_000, DRINK);
    r.judge(27_000, LEAVE);
    r.judge(32_000, "person disappeared");
    r.judge(42_000, "none");
    expect(r.submitted).toEqual([]);
    r.judge(44_000, "none");
    expect(r.submitted).toHaveLength(1);
    r.judge(45_000, APPEAR);
    expect(r.cancels).toEqual([]);
    r.judge(52_000, SIT);
    expect(r.cancels).toEqual([{ kind: "sat_down" }]);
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

  it("(사람, 들고 있다, 치우던 그 컵)이 생기면(컵을 듦) 취소한다. 다른 것(병)을 들면 취소가 아니다", () => {
    const r = rig();
    r.judge(10_000, DRINK);
    r.judge(20_000, LEAVE);
    r.judge(37_000, "none");
    r.hold(39_000, "bottle_1");
    r.hold(39_500, "cup_2");
    expect(r.cancels).toEqual([]);
    r.hold(40_000, "cup_1");
    expect(r.cancels).toEqual([{ kind: "picked_up" }]);
  });

  it("08: 43초 컵 치우기 → 54.8초 병을 듦은 취소가 아니고 → 56.4초 앉음(의자)에서 취소한다", () => {
    const r = rig();
    r.judge(20_000, DRINK);
    r.judge(27_000, LEAVE);
    r.judge(44_000, "none");
    expect(r.submitted).toHaveLength(1);
    r.judge(45_600, APPEAR);
    r.hold(54_800, "bottle_1");
    expect(r.cancels).toEqual([]);
    r.judge(56_400, SIT);
    expect(r.cancels).toEqual([{ kind: "sat_down" }]);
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

describe("타이머를 켜면 대기 알림", () => {
  it("Start_Timer 때 폰 명령 줄에 「사용자가 다시 돌아올 수 있으니 잠시 대기해 주세요」를 한 번 낸다. 같은 판단이 다시 오거나 타이머가 이미 돌면 다시 내지 않는다", () => {
    expect(WAIT_TEXT).toBe("사용자가 다시 돌아올 수 있으니 잠시 대기해 주세요");
    const r = rig();
    r.judge(20_000, DRINK);
    expect(r.notices).toEqual([]);
    const j = r.judge(27_000, LEAVE);
    expect(r.notices).toEqual([[expect.stringMatching(/^userfsm-/), WAIT_TEXT]]);
    r.act.judgment(j);
    r.judge(29_000, LEAVE);
    expect(r.notices).toHaveLength(1);
    r.judge(31_000, SIT);
    r.judge(33_000, LEAVE);
    expect(r.notices).toHaveLength(2);
    expect(r.notices[1]![0]).not.toBe(r.notices[0]![0]);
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
      submit: (d) => submitted.push(d), prepare: () => {}, cancel: () => {}, tvOff: (id) => offs.push(id), notice: () => {} });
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

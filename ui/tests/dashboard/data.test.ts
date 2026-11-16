
import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../../../src/contract/events.ts";
import { EMPTY_DASH, facingOf, reduceDash, stepIndex, thoughtOf } from "../../src/dashboard/data";
import { CUP_FSM_MEMORY, fsmRuleOf } from "../../../src/brain/decision.ts";
import { BRANCHES, COACH, LEFT_SAY, LINES, REASON, branchDecision, type Branch } from "./fixtures";
import { planAt as testPlanAt } from "./fixtures";

const dashboardTestMask = { type: "seen", at_ms: 950, frame_id: "socket-frame", captured_at_ms: 950,
  frame: { width: 640, height: 360 }, shapes: [{ label: "cup", score: 0.77,
    mask: { at: [286, 145, 24, 39], cols: 1, rows: 1, bits: "gA==" } }],
} as unknown as ServerMessage;
const dashboardThoughtTexts = ["관찰 확인", "대상 확인", "단계 실행"];
const sampleLine = (index: number) => "단계 안내 " + index;
function socketInputs(index: number): ServerMessage[] {
  const plan = index === 0 ? null : testPlanAt(index);
  const decision = { type: "brain", event: { type: "decision", status: "valid", seq: index, at_ms: 950,
    action: plan?.goal ?? null, prediction: { observation: "식탁 위의 컵이 보여요.", reasoning: "컵 위치를 확인했어요", task_index: index === 0 ? -1 : 0 },
    fsm: plan ? { state: "left_cup", trigger: null, learned: false } : null, assist: "noonchi",
    world: { objects: [], person_visible: false, vlm_missing: 0, yolo_missing: 0 },
  } } as unknown as ServerMessage;
  const eye = { type: "eye", eye: { position: [5, 4], height_m: 1.2, yaw_deg: 180, pitch_deg: -8, tracking: "ok", at: "2026-11-01T00:00:00.000Z" } } as const;
  const say = { type: "say", at_ms: 951, text: sampleLine(index), id: "test-line-" + index } as const;
  const thought: ServerMessage = { type: "thought", messages: dashboardThoughtTexts.slice(0, index === 0 ? 1 : 3).map((text, i) => ({ id: "test-thought-" + i, text, at_ms: 960 + i, decision: "test-decision" })) };
  return [{ type: "plan", plan }, decision, eye as unknown as ServerMessage, say as unknown as ServerMessage, dashboardTestMask, thought];
}


/** 그 판단의 두 줄이 아직 없을 때: 상태 이름표(없으면 「지금 장면을 살피고 있어요」)와 「생각을 정리하고 있어요」. */
const waiting = (seen: string) => ({ seen, why: "생각을 정리하고 있어요" });

const feed = (ms: ServerMessage[], now = 0) => ms.reduce((s, m) => reduceDash(s, m, now), EMPTY_DASH);
const at = (i: number) => feed(socketInputs(i));

describe("대시보드 자료", () => {
  it("지켜보기: 계획 없음, 마스코트는 그림 그대로, PAM이 대기라 생각 말풍선이 없다", () => {
    const s = at(0);
    expect([stepIndex(s.plan), facingOf(s.plan), thoughtOf(s)]).toEqual([0, "video", null]);
    expect(thoughtOf(EMPTY_DASH)).toBeNull();
  });
  it("생각 말풍선: 행동을 고른 판단의 두 줄(본 것·그래서), FSM 상태 이름표(영어 id가 아닌 화면 글), 행동 이름. 원래 생각(reasoning)은 싣지 않는다", () => {
    expect(thoughtOf(at(1))).toEqual({ lines: LINES, state: "컵을 두고 자리를 뜸", habit: false, assist: "noonchi", action: "컵 치우기" });
  });
  describe("생각 두 줄(thought)", () => {
    const decided = branchDecision(BRANCHES.clear, 3);
    const lines = (id: string, action = "컵 치우기", l = LINES): ServerMessage => ({ type: "thought", id, action, ...l });
    it("원래 생각은 보이지 않는다: 그 판단의 두 줄이 아직 없으면 상태 이름표와 「생각을 정리하고 있어요」, 판단 id가 같은 두 줄이 오면 그 두 줄이다", () => {
      const before = thoughtOf(feed([decided]))!;
      expect(before).toEqual({ lines: waiting("컵을 두고 자리를 뜸"), state: "컵을 두고 자리를 뜸", habit: false, assist: "noonchi", action: "컵 치우기" });
      expect(JSON.stringify(before)).not.toContain(REASON);
      expect(thoughtOf(feed([decided, lines("pam-3")]))).toEqual({ lines: LINES, state: "컵을 두고 자리를 뜸", habit: false, assist: "noonchi", action: "컵 치우기" });
      // 접속 때 다시 받은 것도, 판단보다 먼저 와도 같다
      expect(thoughtOf(feed([decided, { ...lines("pam-3"), replay: true } as ServerMessage]))?.lines).toEqual(LINES);
      expect(thoughtOf(feed([lines("pam-3"), decided]))?.lines).toEqual(LINES);
    });
    it("새 판단의 두 줄이 아직 없으면 같은 행동의 앞 두 줄을 그대로 둔다. 행동이 다르면 앞 두 줄을 쓰지 않는다", () => {
      const next = feed([decided, lines("pam-3"), branchDecision(BRANCHES.clear, 4)]);
      expect(thoughtOf(next)?.lines).toEqual(LINES);
      const water = feed([decided, lines("pam-3"), branchDecision(BRANCHES.water, 4)]);
      expect(thoughtOf(water)?.lines).toEqual(waiting("먹거나 마시는 중"));
      const WATER = { seen: "사람이 먹는 중인데 컵이 비어 있어요", why: "식사 중 빈 컵이라 물을 채우라고 할게요" };
      expect(thoughtOf(reduceDash(water, lines("pam-4", "컵에 물 채워 주기", WATER), 0))?.lines).toEqual(WATER);
    });
    it("연속 행동이 끊기면(대기 판단·다른 행동) 앞 두 줄을 지운다: A→대기→A, A→B→A에서 새 두 줄이 오기 전에는 옛 A 두 줄을 쓰지 않는다", () => {
      const waited = feed([decided, lines("pam-3"), branchDecision(null, 4), branchDecision(BRANCHES.clear, 5)]);
      expect(waited.lines).toBeNull();
      expect(thoughtOf(waited)?.lines).toEqual(waiting("컵을 두고 자리를 뜸"));
      const WATER = { seen: "사람이 먹는 중인데 컵이 비어 있어요", why: "식사 중 빈 컵이라 물을 채우라고 할게요" };
      const switched = feed([decided, lines("pam-3"), branchDecision(BRANCHES.water, 4), lines("pam-4", "컵에 물 채워 주기", WATER), branchDecision(BRANCHES.clear, 5)]);
      expect(switched.lines).toBeNull();
      expect(thoughtOf(switched)?.lines).toEqual(waiting("컵을 두고 자리를 뜸"));
      // 같은 행동이 이어지면 두 줄을 둔다
      expect(feed([decided, lines("pam-3"), branchDecision(BRANCHES.clear, 4)]).lines).toMatchObject({ id: "pam-3" });
    });
    it("상태 이름표가 없으면(fsm 없음·이름표 없는 상태) 「본 것」은 「지금 장면을 살피고 있어요」다", () => {
      const s = feed([decided]);
      const d = s.decision!;
      expect(thoughtOf({ ...s, decision: { ...d, fsm: null } })?.lines).toEqual(waiting("지금 장면을 살피고 있어요"));
      expect(thoughtOf({ ...s, decision: { ...d, fsm: { state: "made_by_reflector", trigger: "t", learned: false } } })?.lines).toEqual(waiting("지금 장면을 살피고 있어요"));
    });
    it("대기 판단이면 두 줄이 있어도 말풍선을 숨기고(null), 반성 생각은 그 반성의 두 줄이다. hello면 지운다", () => {
      expect(thoughtOf(feed([decided, lines("pam-3"), branchDecision(null, 4)]))).toBeNull();
      const rule = { state: "watching_tv", trigger: "사용자가 TV를 보러 소파에 앉는다.", action: "에어컨 켜기" };
      const reflected: ServerMessage = { type: "brain", event: { type: "reflection", at_ms: 1_794_214_900_000, day: "2026-11-08", ok: true, version: 3, applies_day: "2026-11-09", text: "반성 완료", learned: [rule], active: [rule], dropped: [] } };
      expect(thoughtOf(feed([decided, lines("pam-3"), reflected]))?.lines).toEqual({ seen: "사용자가 TV를 보러 소파에 앉는다", why: "새로 배운 습관이에요" });
      expect(reduceDash(feed([decided, lines("pam-3")]), { type: "hello", devices: 1, provider: null, hub: "memory", home: "apartment" }, 0)).toEqual(EMPTY_DASH);
    });
  });
  it("서버가 상태를 못 찾았거나(fsm null·없음, fsm.state null) 상태는 null이다(칩을 숨긴다). 이름표가 없는 상태면 그 트리거를 보인다", () => {
    const s = at(1);
    const d = s.decision!;
    expect(thoughtOf({ ...s, decision: { ...d, fsm: null } })?.state).toBeNull();
    expect(thoughtOf({ ...s, decision: { ...d, fsm: undefined } })?.state).toBeNull();
    expect(thoughtOf({ ...s, decision: { ...d, fsm: { state: null, trigger: "t", learned: false } } })?.state).toBeNull();
    expect(thoughtOf({ ...s, decision: { ...d, fsm: { state: "made_by_reflector", trigger: "t", learned: false } } })).toMatchObject({ state: "t", action: "컵 치우기" });
    expect(thoughtOf({ ...s, decision: { ...d, fsm: { state: "made_by_reflector", trigger: null, learned: false } } })?.state).toBeNull();
  });
  it("고른 행동에 배운 규칙이 있으면 습관이고, 서버가 붙인 행동 종류(눈치·코치)를 그대로 보인다", () => {
    const s = at(1);
    const d = s.decision!;
    expect(thoughtOf({ ...s, decision: { ...d, action: "에어컨 켜기", fsm: { state: "watching_tv", trigger: null, learned: true }, assist: "noonchi" } }))
      .toMatchObject({ state: "TV 보는 중", habit: true, assist: "noonchi", action: "에어컨 켜기" });
    expect(thoughtOf({ ...s, decision: { ...d, action: "에어컨 켜기", fsm: { state: null, trigger: null, learned: true }, assist: "noonchi" } }))
      .toMatchObject({ state: null, habit: true });
    expect(thoughtOf({ ...s, decision: { ...d, action: "라면 끓이기 알려 주기", fsm: null, assist: "coach" } })).toMatchObject({ habit: false, assist: "coach" });
  });
  describe("컵 갈래(그대로 두기·채워 주기)", () => {
    const decided = (b: Branch | null, seq: number): ServerMessage => branchDecision(b, seq);
    it("그대로 두기 판단이면 생각 말풍선은 생각 한 문장, 「상태 · 컵을 두고 자리를 뜸」, 「눈치 · 컵 그대로 두기」다. 계획이 없어 마스코트는 그림 그대로다", () => {
      const s = feed([decided(BRANCHES.leave, 1), { type: "say", text: LEFT_SAY }]);
      expect(thoughtOf(s)).toEqual({ lines: waiting("컵을 두고 자리를 뜸"), state: "컵을 두고 자리를 뜸", habit: false, assist: "noonchi", action: "컵 그대로 두기" });
      expect([stepIndex(s.plan), facingOf(s.plan), s.say]).toEqual([0, "video", "컵을 그대로 두기로 했어요."]);
    });
    it("물 채워 주기 판단이면 「상태 · 먹거나 마시는 중」, 「눈치 · 컵에 물 채워 주기」, 콜라면 「상태 · TV 보는 중」, 「눈치 · 컵에 콜라 따라 주기」다", () => {
      expect(thoughtOf(feed([decided(BRANCHES.water, 1)]))).toEqual({ lines: waiting("먹거나 마시는 중"), state: "먹거나 마시는 중", habit: false, assist: "noonchi", action: "컵에 물 채워 주기" });
      expect(thoughtOf(feed([decided(BRANCHES.cola, 1)]))).toEqual({ lines: waiting("TV 보는 중"), state: "TV 보는 중", habit: false, assist: "noonchi", action: "컵에 콜라 따라 주기" });
    });
    it("그 뒤 대기 판단이 오면 말풍선을 숨기고, 다시 치우기 판단이 오면 그 판단을 보인다(더 보다가 치움)", () => {
      const waited = feed([decided(BRANCHES.leave, 1), decided(null, 2)]);
      expect(thoughtOf(waited)).toBeNull();
      expect(thoughtOf(reduceDash(waited, decided(BRANCHES.clear, 3), 0))).toMatchObject({ state: "컵을 두고 자리를 뜸", action: "컵 치우기" });
    });
    it("코치 판단이면 「상태 · 주방에서 할 일을 찾음」, 「코치 · 라면 끓이기 알려 주기」다. 그 규칙은 서버 FSM 기억의 cooking 상태에 있다", () => {
      expect(thoughtOf(feed([decided(COACH, 1)]))).toEqual({ lines: waiting("주방에서 할 일을 찾음"), state: "주방에서 할 일을 찾음", habit: false, assist: "coach", action: "라면 끓이기 알려 주기" });
      expect(fsmRuleOf(CUP_FSM_MEMORY, "fsm", COACH.action)).toEqual({ state: COACH.state, trigger: COACH.trigger, learned: false });
    });
    it("치우기·물·콜라 갈래 판단의 상태 id는 서버 FSM 기억(CUP_FSM_MEMORY)에서 그 행동의 규칙이 있는 상태다. 그대로 두기는 seed 규칙이 없다(컵을 두고 떠나면 치우는 습관, 반성이 배우면 생긴다)", () => {
      for (const b of [BRANCHES.clear, BRANCHES.water, BRANCHES.cola]) expect(fsmRuleOf(CUP_FSM_MEMORY, "fsm", b.action), b.action).toEqual({ state: b.state, trigger: b.trigger, learned: false });
      expect(fsmRuleOf(CUP_FSM_MEMORY, "fsm", BRANCHES.leave.action)).toBeNull();
    });
  });
  it("계획 단계마다 번호·마스코트·말이 따라간다", () => {
    const says = [1, 2, 3, 4].map(sampleLine);
    for (let n = 1; n <= 4; n++) {
      const s = at(n);
      expect([stepIndex(s.plan), facingOf(s.plan), s.say, thoughtOf(s)?.action]).toEqual([n, "twin", says[n - 1], "컵 치우기"]);
    }
  });
  it("추정 눈은 버리고, 같은 계획의 옛 번호도 버린다", () => {
    const s = at(2);
    const eye = reduceDash(s, { type: "eye", eye: { ...s.eye!, position: [0, 0], estimated: true } }, 0);
    expect(eye.eye!.position).toEqual(s.eye!.position);
    const old = reduceDash(s, { type: "plan", plan: { ...s.plan!, revision: s.plan!.revision - 1 } }, 0);
    expect(old.plan).toBe(s.plan);
  });
  it("물체 모양(seen)은 대시보드 자료에 넣지 않는다(초당 10번 와도 화면 전체를 다시 그리지 않게, masks.ts 저장소가 든다)", () => {
    const s = at(1);
    const seen = (socketInputs(1)).find((m) => m.type === "seen")!;
    expect(seen).toMatchObject({ type: "seen", frame: { width: 640, height: 360 }, shapes: [{ label: "cup" }] });
    expect(reduceDash(s, seen, 5)).toBe(s);
    expect(Object.keys(s).sort()).toEqual(["decision", "eye", "lines", "plan", "reflection", "say"]);
  });
  describe("반성 뒤 생각 말풍선", () => {
    const AIRCON = { state: "watching_tv", trigger: "사용자가 TV를 보러 소파에 앉는다.", action: "에어컨 켜기" };
    const NIGHT = { state: "left_cup", trigger: "밤에 사용자가 식탁을 떠난다.", action: "컵 치우기" };
    const reflected = (at: number, learned: typeof AIRCON[], active: typeof AIRCON[], replay = false): ServerMessage => ({
      type: "brain", ...(replay ? { replay: true as const } : {}),
      event: { type: "reflection", at_ms: at, day: "2026-11-08", ok: true, version: 3, applies_day: "2026-11-09", text: "반성 완료", learned, active, dropped: [] },
    });
    const decidedAt = (at: number): ServerMessage => {
      const m = branchDecision(BRANCHES.clear, 1) as Extract<ServerMessage, { type: "brain" }>;
      return { ...m, event: { ...m.event, at_ms: at } } as ServerMessage;
    };

    it("마지막 유효 판단보다 새 반성에 새로 배운 규칙이 있으면 첫 규칙: 생각은 그 트리거, 「습관 · 새로 배움」, 「눈치 · 행동」", () => {
      expect(thoughtOf(feed([decidedAt(1000), reflected(2000, [NIGHT], [AIRCON, NIGHT])]))).toEqual({
        lines: { seen: "밤에 사용자가 식탁을 떠난다", why: "새로 배운 습관이에요" }, state: "새로 배움", habit: true, assist: "noonchi", action: NIGHT.action,
      });
    });

    it("새로 배운 규칙이 없고 쓰는 습관이 있으면 첫 규칙: 「습관 · 배운 규칙」(상태 null). 다시 받은 반성(replay)도 같다", () => {
      expect(thoughtOf(feed([reflected(2000, [], [AIRCON], true)]))).toEqual({ lines: { seen: "사용자가 TV를 보러 소파에 앉는다", why: "전에 배운 습관이에요" }, state: null, habit: true, assist: "noonchi", action: AIRCON.action });
    });

    it("다음 판단이 오면 그 판단으로 바뀌고, 둘 다 비면 그대로다", () => {
      const s = feed([reflected(2000, [NIGHT], [NIGHT]), decidedAt(3000)]);
      expect(thoughtOf(s)).toMatchObject({ action: "컵 치우기", state: "컵을 두고 자리를 뜸", habit: false });
      expect(thoughtOf(feed([decidedAt(1000), reflected(2000, [], [])]))).toEqual(thoughtOf(feed([decidedAt(1000)])));
      expect(thoughtOf(feed([reflected(2000, [], [])]))).toBeNull();
    });
  });

  it("hello면 처음으로 돌린다(접속 스냅숏이 뒤따름)", () => {
    expect(reduceDash(at(3), { type: "hello", devices: 1, provider: null, hub: "memory", home: "mokryeon_180b" }, 0)).toEqual(EMPTY_DASH);
  });
});

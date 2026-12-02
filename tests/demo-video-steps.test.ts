// 시연 영상 컵 장면(오프닝 · 시나리오 1 ①~⑤)마다 그 장면이 시스템에서 참인지 본다. 합성 기록(녹화 VLM 답을 프레임으로 가리킴)을 진짜 노드로 재생하고,
// 그 기록 줄을 기록 DB의 그날에 옮겨 쓴 뒤 밤 반성 → 다음 날 기억으로 잇는다(tests/helpers/demo-days.ts). TV · 저녁 장면은 tests/demo-video-tv.test.ts.
import { describe, expect, it } from "vitest";
import { replayTraceRows, type ReplayView } from "./helpers/scenario1-replay.js";
import { daysChain } from "./helpers/demo-days.js";
import { AFTER_NEXT_FSM_MEMORY } from "../scripts/learned-memory.js";
import { CUP_FSM_MEMORY } from "../src/brain/decision.js";
import { withCupRule } from "../src/brain/history/cup-rules.js";
import { GOAL_LOG } from "../src/act/labels.js";

const LEAVE_CLEAR = withCupRule(CUP_FSM_MEMORY, "cup_leave_clear");
const cupKinds = (r: ReplayView) => r.cupEvents.map((e) => (e.kind === "put_away" ? `put_away:${e.by}` : e.kind));
const goalLog = (r: ReplayView) => r.history.filter((h) => h.kind === "goal").map((h) => h.text);
const drinkingFirst = (m: { states: { id: string; next: unknown[] }[] }) => m.states.find((s) => s.id === "drinking")!.next[0];
/** Agent Trace 줄 「이름:입력:출력」. */
const lines = (r: ReplayView) => r.rows.map((x) => `${x.name}:${x.input}:${x.output}`);

describe("오프닝", { timeout: 120_000 }, () => {
  // 손에 있음 답은 VLM 해석 그대로 식탁의 그 컵에 잇는다(src/world/state/sceneobjects.ts liftTarget)
  it("관찰 학습 중 식탁에서 컵을 들고 마시면 키워드 네 칸 「식탁 식사 자리 · 앉아 있음 · 컵 · 컵을 들어 마심」이 나오고 계획 단계 명령은 없다", async () => {
    const r = await replayTraceRows("carry", { learning: true, memory: CUP_FSM_MEMORY });
    expect(r.keywords).toContainEqual({ place: "식탁 식사 자리", posture: "앉아 있음", object: "컵", action: "컵을 들어 마심" });
    expect(r.commands).toEqual([]);
  });
});

describe("시나리오 1 컵", { timeout: 600_000 }, () => {
  it("① 관찰 학습: 사용자가 컵을 든 채 떠나 싱크대에 놓으면 손에 든 컵의 cup_left 다음 put_away resident, 폰은 주방 입구로 갔다가 식탁 관찰 자리로 돌아오고 컵 명령은 없다", async () => {
    const r = await replayTraceRows("carry", { learning: true, memory: CUP_FSM_MEMORY });
    expect(cupKinds(r)).toEqual(["cup_left", "put_away:resident"]);
    // 냉장고 문 → 주방 입구, 앉음 → 식탁 관찰 자리, 컵 든 채 떠남 → 주방 입구, 주방 입구에 아무도 없음 → 식탁 관찰 자리
    expect(r.visits).toEqual(["kitchen_entry", "meal_watch", "kitchen_entry", "meal_watch"]);
    expect(r.commands).toEqual([]);
  });

  it("①×2 → 밤 반성 → 바로 정리 FSM, 두 번 다 뒤따름", async () => {
    const c = await daysChain([[{ variant: "carry", learning: true }, { variant: "carry", learning: true }]], CUP_FSM_MEMORY);
    expect(c.night(0).checks.find((x) => x.rule === "cup_leave_clear")!.moments.map((m) => m.verdict)).toEqual(["followed", "followed"]);
    expect(drinkingFirst(c.memoryAfter(0))).toEqual(drinkingFirst(LEAVE_CLEAR));
  });

  it("② 바로 정리 FSM: 떠나면 확인 없이 첫 선택 「컵을 내려놓고 자리에서 일어남 → 컵 정리 시작 · 배운 전이」, 폰은 네 단계, 컵 사건은 cup_left · put_away", async () => {
    const r = await replayTraceRows("direct", { memory: LEAVE_CLEAR });
    expect(goalLog(r)).not.toContain(GOAL_LOG.checking);
    expect(lines(r)).toContain("행동 선택:컵을 내려놓고 자리에서 일어남:컵 정리 시작 · 배운 전이");
    expect(r.rows.some((x) => x.output === "다음 활동 관찰 중")).toBe(false);
    expect(r.commands.map((m) => m.text)).toEqual(["식탁으로 이동해 주세요", "컵을 들어 주세요", "싱크대로 이동해 주세요", "컵을 놓아 주세요"]);
    expect(cupKinds(r)).toEqual(["cup_left", "put_away:assistance"]);
  });

  it("③ 이른 정리 뒤 돌아옴: 폰은 식탁 관찰 자리로 돌아가 있고, 사용자가 식탁에 오면 missed", async () => {
    const r = await replayTraceRows("early_back", { memory: LEAVE_CLEAR });
    expect(r.visits.at(-1)).toBe("meal_watch");
    expect(cupKinds(r)).toEqual(["cup_left", "put_away:assistance", "missed"]);
  });

  it("⑤ 다음 활동 관찰 FSM: 첫 선택 「컵 사용 종료 여부 미확정 → 사용자의 다음 활동 관찰」, 돌아와 마시면 「컵 사용 계속」으로 거두고 컵 명령 없음", async () => {
    const r = await replayTraceRows("resume", { memory: AFTER_NEXT_FSM_MEMORY });
    expect(r.visits).toEqual(["kitchen_entry", "meal_watch", "kitchen_entry", "meal_watch"]);
    expect(lines(r)).toContain("대기 판단:컵 사용 종료 여부 미확정:사용자의 다음 활동 관찰");
    expect(r.rows.some((x) => x.name === "목표 준비" && x.output === "컵 사용 계속")).toBe(true);
    expect(goalLog(r)).toEqual(expect.arrayContaining([GOAL_LOG.checking, GOAL_LOG.dropped(GOAL_LOG.why.resumed)]));
    expect(cupKinds(r)).toEqual(["cup_left", "reused"]);
    expect(r.commands).toEqual([]);
  });

  it("①①│②│③④ 밤마다 반성: ④ 관찰 학습은 컵 명령 없이 reused, 셋째 밤 바로 정리는 떨어지고 다음 활동 관찰 FSM. ⑤ 날과 견주면 첫 선택이 정리 → 관찰", async () => {
    const c = await daysChain([
      [{ variant: "carry", learning: true }, { variant: "carry", learning: true }],
      [{ variant: "direct" }],
      [{ variant: "early_back" }, { variant: "resume_learn", learning: true }],
      [{ variant: "resume" }],
    ], CUP_FSM_MEMORY);
    expect(c.views[2]![1]!.commands).toEqual([]);
    expect(cupKinds(c.views[2]![1]!)).toEqual(["cup_left", "reused"]);
    // 반례(③ missed · ④ reused)가 있는 밤에만 「사용이 끝난 뒤 정리」가 실리고 판본은 그것이다
    expect(c.night(2).checks.find((x) => x.rule === "cup_leave_clear")!.moments.map((m) => m.outcome)).toEqual(expect.arrayContaining(["missed", "reused"]));
    expect(c.night(2).checks.find((x) => x.rule === "cup_after_next")).toBeDefined();
    expect(c.memoryAfter(2)).toEqual(withCupRule(c.memoryAfter(2), "cup_after_next"));
    expect(drinkingFirst(c.memoryAfter(2))).toMatchObject({ to: "away" });
    const cmp = c.compare(2, 3);
    expect([cmp.from?.first, cmp.to?.first]).toEqual(["clear", "observe"]);
    expect(cmp.added.map((a) => a.outcome)).toEqual(["missed", "reused"]);
  });
});

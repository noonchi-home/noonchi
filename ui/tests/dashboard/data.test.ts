
import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../../../src/contract/events.ts";
import { BOX_TTL_MS, EMPTY_DASH, facingOf, fsmOf, liveBoxes, reduceDash, stepIndex } from "../../src/dashboard/data";
import { planAt as testPlanAt } from "./fixtures";

const dashboardTestObserve = { type: "brain", event: { type: "observe", at_ms: 950,
  frame: { width: 640, height: 360 }, observation: "관찰", boxes: [{ label: "cup", score: 0.77, box: [286, 145, 24, 39] }],
} } as unknown as ServerMessage;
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
  return [{ type: "plan", plan }, decision, eye as unknown as ServerMessage, say as unknown as ServerMessage, dashboardTestObserve];
}


const feed = (ms: ServerMessage[], now = 0) => ms.reduce((s, m) => reduceDash(s, m, now), EMPTY_DASH);
const at = (i: number) => feed(socketInputs(i));

describe("대시보드 자료", () => {
  it("지켜보기: 계획 없음, 마스코트는 영상, 행동 대기", () => {
    const s = at(0);
    expect([stepIndex(s.plan), facingOf(s.plan), fsmOf(s).action]).toEqual([0, "video", "대기"]);
  });
  it("계획 단계마다 번호·마스코트·말이 따라간다", () => {
    const says = [1, 2, 3, 4].map(sampleLine);
    for (let n = 1; n <= 4; n++) {
      const s = at(n);
      expect([stepIndex(s.plan), facingOf(s.plan), s.say, fsmOf(s).action]).toEqual([n, "twin", says[n - 1], "컵 치우기"]);
    }
  });
  it("추정 눈은 버리고, 같은 계획의 옛 번호도 버린다", () => {
    const s = at(2);
    const eye = reduceDash(s, { type: "eye", eye: { ...s.eye!, position: [0, 0], estimated: true } }, 0);
    expect(eye.eye!.position).toEqual(s.eye!.position);
    const old = reduceDash(s, { type: "plan", plan: { ...s.plan!, revision: s.plan!.revision - 1 } }, 0);
    expect(old.plan).toBe(s.plan);
  });
  it("YOLO 상자는 3초 동안만, 이름은 한국어, 상자는 [왼쪽, 위, 오른쪽, 아래]", () => {
    const s = feed(socketInputs(1), 1000);
    const [cup] = liveBoxes(s, 1000);
    expect(cup!.label).toBe("컵");
    expect(cup!.box[2]).toBeGreaterThan(cup!.box[0]);
    expect(liveBoxes(s, 1000 + BOX_TTL_MS + 1)).toEqual([]);
  });
  it("hello면 처음으로 돌린다(접속 스냅숏이 뒤따름)", () => {
    expect(reduceDash(at(3), { type: "hello", devices: 1, provider: null, hub: "memory", home: "mokryeon_180b" }, 0)).toEqual(EMPTY_DASH);
  });
});

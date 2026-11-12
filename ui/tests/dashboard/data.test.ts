
import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../../../src/contract/events.ts";
import { EMPTY_DASH, facingOf, fsmOf, reduceDash, stepIndex } from "../../src/dashboard/data";
import { planAt as testPlanAt } from "./fixtures";

const dashboardTestMask = { type: "seen", at_ms: 950, frame_id: "socket-frame", captured_at_ms: 950,
  frame: { width: 640, height: 360 }, shapes: [{ label: "cup", score: 0.77,
    mask: { at: [286, 145, 24, 39], cols: 1, rows: 1, bits: "gA==" } }],
} as unknown as ServerMessage;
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
  return [{ type: "plan", plan }, decision, eye as unknown as ServerMessage, say as unknown as ServerMessage, dashboardTestMask];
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
  it("물체 모양(seen)은 대시보드 자료에 넣지 않는다(초당 10번 와도 화면 전체를 다시 그리지 않게, masks.ts 저장소가 든다)", () => {
    const s = at(1);
    const seen = (socketInputs(1)).find((m) => m.type === "seen")!;
    expect(seen).toMatchObject({ type: "seen", frame: { width: 640, height: 360 }, shapes: [{ label: "cup" }] });
    expect(reduceDash(s, seen, 5)).toBe(s);
    expect(Object.keys(s).sort()).toEqual(["decision", "eye", "plan", "say"]);
  });
  it("hello면 처음으로 돌린다(접속 스냅숏이 뒤따름)", () => {
    expect(reduceDash(at(3), { type: "hello", devices: 1, provider: null, hub: "memory", home: "mokryeon_180b" }, 0)).toEqual(EMPTY_DASH);
  });
});

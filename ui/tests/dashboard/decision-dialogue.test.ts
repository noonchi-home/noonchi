import { expect, it } from "vitest";
import type { ManualDecision, ManualObservation } from "../../../src/contract/manual-learning.ts";
import { decisionDialogue } from "../../src/dashboard/decision-dialogue";

function observation(signal: ManualObservation["signal"], actor: ManualObservation["actor"], medium: ManualObservation["evidence"]["medium"] = "video"): ManualObservation {
  return { signal, actor, atMs: 1000, scene: "living", target: "target", evidence: { medium, ref: "clip", offsetMs: 1000 } };
}

function decision(action: ManualDecision["action"], reason: string): ManualDecision {
  return { action, reason, target: "target", id: "selected" };
}

const wait = decision("wait", "새 실행 근거 대기");

it("voices the observed empty seat, the reason for turning the TV off and the separate later outcome", () => {
  expect(decisionDialogue(decision("turn_off", "시청 종료, 빈 시청 자리와 켜진 TV 확인"), observation("viewing_area_empty", "resident")))
    .toEqual(["시청 자리가 비었고 TV는 아직 켜져 있어요.", "TV를 끌게요."]);
  expect(decisionDialogue(wait, observation("tv_off", "unknown"))).toEqual(["TV가 꺼진 걸 봤어요.", "다음 변화를 기다릴게요."]);
  expect(decisionDialogue(wait, observation("tv_off", "resident"))[0]).toBe("TV를 직접 끄셨네요.");
  expect(decisionDialogue(wait, observation("tv_off", "device", "simulated"))[0]).toBe("모의 기록을 보니 TV가 꺼져 있어요.");
  expect(decisionDialogue(wait, observation("tv_off", "device", "device"))[0]).toBe("기기 신호를 보니 TV가 꺼져 있어요.");
});

it("credits finding, carrying and placing the cup to the recorded actor", () => {
  expect(decisionDialogue(wait, observation("cup_carried_by_resident", "resident"))[0]).toBe("컵을 직접 들고 가시네요.");
  expect(decisionDialogue(wait, observation("cup_in_sink", "resident"))[0]).toBe("컵을 싱크대에 직접 놓으셨네요.");
  expect(decisionDialogue(wait, observation("cup_in_sink", "performer"))[0]).toBe("다른 분이 컵을 싱크대에 놓았어요.");
  expect(decisionDialogue(wait, observation("cup_in_sink", "unknown"))[0]).toBe("컵이 싱크대에 있어요.");
  expect(decisionDialogue(decision("wait", "같은 컵을 다시 사용함"), observation("cup_reused", "resident")))
    .toEqual(["아까 쓰시던 컵을 다시 쓰셨네요.", "다음 변화를 기다릴게요."]);
});

it("keeps observations from a different activity while selecting a cup action", () => {
  const watching = { ...observation("watching", "resident"), target: "tv" };
  expect(decisionDialogue(decision("carry_cup", "원래 컵이 식탁에 남고 비었음을 확인"), watching))
    .toEqual(["TV를 보고 계시네요.", "아까 쓰시던 컵이 빈 채로 식탁에 남아 있어요.", "그 컵을 정리할게요."]);
  expect(decisionDialogue(decision("inspect_cup", "컵 내용물 미확인"), observation("cup_contents_unknown", "unknown")))
    .toEqual(["컵 안에 무엇이 있는지 아직 모르겠어요.", "컵 안을 살펴볼게요."]);
});

it("retains older reasons and works before either the first decision or first observation", () => {
  const old = decision("ask_resident", "이전 세션의 근거");
  expect(decisionDialogue(old, undefined)).toEqual(["기록에는 ‘이전 세션의 근거’라고 적혀 있어요.", "남은 음료를 어떻게 할지 여쭤볼게요."]);
  expect(decisionDialogue(null, observation("cup_empty", "unknown"))).toEqual(["컵이 비어 있어요."]);
  expect(decisionDialogue(undefined, undefined)).toEqual(["첫 관찰을 기다리고 있어요."]);
});

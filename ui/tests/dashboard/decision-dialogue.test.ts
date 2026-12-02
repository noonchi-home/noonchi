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

it("says the TV is off once the command's result is seen, instead of the reason that is no longer true", () => {
  const off = decision("turn_off", "시청 종료, 빈 시청 자리와 켜진 TV 확인");
  expect(decisionDialogue(off, observation("viewing_area_empty", "resident"), { device: "target", power: "off" }))
    .toEqual(["TV가 꺼진 걸 확인했어요."]);
  // 다른 기기의 결과나 켜짐 결과는 이 판단의 결과가 아니다
  expect(decisionDialogue(off, observation("viewing_area_empty", "resident"), { device: "tv_other", power: "off" }))
    .toEqual(["시청 자리가 비었고 TV는 아직 켜져 있어요.", "TV를 끌게요."]);
  expect(decisionDialogue(off, observation("viewing_area_empty", "resident"), { device: "target", power: "on" }))
    .toEqual(["시청 자리가 비었고 TV는 아직 켜져 있어요.", "TV를 끌게요."]);
});

it("credits finding, carrying and placing the cup to the recorded actor", () => {
  expect(decisionDialogue(wait, observation("cup_carried_by_resident", "resident"))[0]).toBe("컵을 직접 들고 가시네요.");
  expect(decisionDialogue(wait, observation("cup_in_sink", "resident"))[0]).toBe("컵을 싱크대에 직접 놓으셨네요.");
  expect(decisionDialogue(wait, observation("cup_in_sink", "performer"))[0]).toBe("컵을 싱크대에 놓았어요.");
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

it("시연자는 클로이드의 손이라 그 관찰은 로봇이 직접 한 말로 쓴다", () => {
  expect(decisionDialogue(wait, observation("cup_carried", "performer"))[0]).toBe("컵을 옮기고 있어요.");
  expect(decisionDialogue(wait, observation("tv_off", "performer"))[0]).toBe("TV를 껐어요.");
  const signals: ManualObservation["signal"][] = ["watching", "viewer_left", "tv_on", "tv_off", "drinking", "cup_left", "cup_carried",
    "cup_carried_by_resident", "cup_reused", "cup_in_sink", "drink_finished"];
  for (const signal of signals) expect(decisionDialogue(wait, observation(signal, "performer"))[0]).not.toMatch(/다른 분|누군가/);
});

it("실행 중인 판단은 근거 대신 지금 관찰과 진행형 말로 쓴다", () => {
  const carry = decision("carry_cup", "원래 컵이 식탁에 남고 비었음을 확인");
  // 로봇 자신(시연자 손·로봇)이 한 일은 그 말만 쓴다: 진행형 말을 덧붙이면 같은 말이 겹친다
  expect(decisionDialogue(carry, observation("cup_carried", "performer"), undefined, true)).toEqual(["컵을 옮기고 있어요."]);
  expect(decisionDialogue(carry, observation("cup_in_sink", "performer"), undefined, true)).toEqual(["컵을 싱크대에 놓았어요."]);
  expect(decisionDialogue(decision("turn_off", "시청 종료, 빈 시청 자리와 켜진 TV 확인"), observation("tv_off", "agent"), undefined, true))
    .toEqual(["로봇이 TV를 껐어요."]);
  expect(decisionDialogue(decision("inspect_cup", "컵 내용물 미확인"), observation("cup_left", "resident"), undefined, true))
    .toEqual(["컵을 두고 자리를 뜨셨네요.", "컵 안을 살펴보고 있어요."]);
  expect(decisionDialogue(carry, undefined, undefined, true)).toEqual(["컵을 정리하고 있어요."]);
});

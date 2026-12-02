import type { ManualDecision, ManualObservation, ManualSignal } from "../../../src/contract/manual-learning.ts";

const intention: Record<ManualDecision["action"], string> = {
  wait: "다음 변화를 기다릴게요.",
  turn_off: "TV를 끌게요.",
  observe_next: "조금 더 지켜볼게요.",
  inspect_cup: "컵 안을 살펴볼게요.",
  ask_resident: "남은 음료를 어떻게 할지 여쭤볼게요.",
  carry_cup: "그 컵을 정리할게요.",
};
/** 로봇이 그 판단을 실행하는 동안의 말. */
const doing: Record<ManualDecision["action"], string> = {
  wait: "다음 변화를 기다리고 있어요.",
  turn_off: "TV를 끄고 있어요.",
  observe_next: "조금 더 지켜보고 있어요.",
  inspect_cup: "컵 안을 살펴보고 있어요.",
  ask_resident: "남은 음료를 어떻게 할지 여쭤보고 있어요.",
  carry_cup: "컵을 정리하고 있어요.",
};

const reasons = new Map<string, { line: string; covered?: readonly ManualSignal[] }>([
  ["새 실행 근거 대기", { line: "" }],
  ["사용자 본인의 활동인지 미확인", { line: "사용자분이 하신 일인지는 아직 모르겠어요." }],
  ["이미 취소됐거나 현재 시점과 맞지 않는 타이머", { line: "이 알림은 지금 기다리던 타이머와 맞지 않아요.", covered: ["timeout"] }],
  ["시청 종료, 빈 시청 자리와 켜진 TV 확인", { line: "시청 자리가 비었고 TV는 아직 켜져 있어요.", covered: ["viewing_area_empty", "tv_on"] }],
  ["원래 컵이 식탁에 남았는지 확인", { line: "아까 쓰시던 컵이 아직 식탁에 있는지 모르겠어요." }],
  ["사용 종료 미확정 · 다음 활동 관찰", { line: "컵을 다 쓰셨는지 아직 모르겠어요." }],
  ["컵 내용물 미확인", { line: "컵 안에 무엇이 있는지 아직 모르겠어요.", covered: ["cup_contents_unknown"] }],
  ["남은 음료 처리 의사 확인", { line: "컵에 음료가 남아 있어요.", covered: ["cup_contains_drink"] }],
  ["원래 컵이 식탁에 남고 비었음을 확인", { line: "아까 쓰시던 컵이 빈 채로 식탁에 남아 있어요.", covered: ["cup_empty", "cup_on_table"] }],
  ["같은 컵을 다시 사용함", { line: "아까 쓰시던 컵을 다시 쓰셨네요.", covered: ["cup_reused"] }],
]);

/** 시연자(performer)는 클로이드의 손이다: 그 관찰은 로봇이 직접 한 말로 쓴다. */
function performerText(signal: ManualObservation["signal"]): string | undefined {
  switch (signal) {
    case "cup_carried":
    case "cup_carried_by_resident": return "컵을 옮기고 있어요.";
    case "cup_in_sink": return "컵을 싱크대에 놓았어요.";
    case "tv_on": return "TV를 켰어요.";
    case "tv_off": return "TV를 껐어요.";
    case "watching": return "TV를 보고 있어요.";
    case "viewer_left": return "시청 자리를 떠났어요.";
    case "drinking": return "컵으로 음료를 마시고 있어요.";
    case "cup_left": return "컵을 두고 자리를 떴어요.";
    case "cup_reused": return "아까 그 컵을 다시 썼어요.";
    case "drink_finished": return "음료 마시기를 마쳤어요.";
  }
}

function observationText({ signal, actor, evidence }: ManualObservation): string {
  if (actor === "performer") {
    const own = performerText(signal);
    if (own) return own;
  }
  const resident = actor === "resident";
  const person = actor === "agent" ? "로봇이 " : "누군가 ";
  const visual = evidence.medium === "video" || evidence.medium === "phone";
  switch (signal) {
    case "watching": return resident ? "TV를 보고 계시네요." : person + "TV를 보고 있어요.";
    case "viewer_left": return resident ? "TV를 보시던 자리를 떠나셨어요." : person + "시청 자리를 떠났어요.";
    case "viewing_area_empty": return "시청 자리가 비어 있어요.";
    case "viewer_present": return "시청 자리에 사람이 있어요.";
    case "tv_on":
    case "tv_off": {
      const on = signal === "tv_on";
      if (resident) return on ? "TV를 직접 켜셨네요." : "TV를 직접 끄셨네요.";
      if (actor === "agent") return person + (on ? "TV를 켰어요." : "TV를 껐어요.");
      if (visual) return on ? "TV가 켜진 걸 봤어요." : "TV가 꺼진 걸 봤어요.";
      return on ? "TV가 켜져 있어요." : "TV가 꺼져 있어요.";
    }
    case "drinking": return resident ? "컵으로 음료를 마시고 계세요." : person + "컵으로 음료를 마시고 있어요.";
    case "cup_left": return resident ? "컵을 두고 자리를 뜨셨네요." : person + "컵을 두고 자리를 떴어요.";
    case "cup_on_table": return "식탁 위에 컵이 있어요.";
    case "cup_carried":
    case "cup_carried_by_resident": return resident ? "컵을 직접 들고 가시네요." : person + "컵을 들고 가고 있어요.";
    case "cup_reused": return resident ? "아까 쓰시던 컵을 다시 쓰셨네요." : person + "아까 그 컵을 다시 썼어요.";
    case "cup_missing_on_return": return resident ? "돌아오셨는데 아까 그 자리에 컵이 없어요." : "돌아왔을 때 아까 그 자리에 컵이 없었어요.";
    case "cup_in_sink":
      if (resident) return "컵을 싱크대에 직접 놓으셨네요.";
      if (actor === "agent") return person + "컵을 싱크대에 놓았어요.";
      return "컵이 싱크대에 있어요.";
    case "cup_empty": return "컵이 비어 있어요.";
    case "cup_contains_drink": return "컵에 음료가 남아 있어요.";
    case "cup_contents_unknown": return "컵 안에 무엇이 있는지 아직 모르겠어요.";
    case "drink_finished": return resident ? "음료 마시기를 마치셨네요." : person + "음료 마시기를 마쳤어요.";
    case "timeout": return "타이머 알림이 왔어요.";
  }
}

const source: Record<ManualObservation["evidence"]["medium"], string> = {
  video: "", phone: "", clock: "", simulated: "모의 기록을 보니 ",
  device: "기기 신호를 보니 ", external: "외부 기록을 보니 ",
};

export function decisionDialogue(
  decision: ManualDecision | null | undefined,
  observation: ManualObservation | null | undefined,
  /** 이 판단의 명령 뒤에 영상·카메라로 확인한 TV 전원(observed-tv-result.ts latestTvResult). */
  outcome?: { device: string; power: "on" | "off" },
  /** 로봇이 이 판단을 실행하는 중(monitor-view.ts runningDecision). 판단 근거 대신 지금 관찰과 진행형 말을 쓴다.
   *  지금 관찰이 로봇 자신(시연자 손·로봇)이 한 일이면 그 말만 쓴다. */
  running = false,
): string[] {
  // 끄기 판단의 결과가 확인되면 「아직 켜져 있어요」 같은 지난 근거 대신 결과를 말한다
  if (decision?.action === "turn_off" && outcome?.power === "off" && outcome.device === decision.target)
    return ["TV가 꺼진 걸 확인했어요."];
  if (decision && running) {
    if (!observation) return [doing[decision.action]];
    const said = source[observation.evidence.medium] + observationText(observation);
    // 로봇 자신이 한 일은 그 자체가 진행 말이다. 진행형 말을 덧붙이면 「컵을 옮기고 있어요. 컵을 정리하고 있어요.」처럼 겹친다
    return observation.actor === "performer" || observation.actor === "agent" ? [said] : [said, doing[decision.action]];
  }
  const reason = decision && reasons.get(decision.reason);
  let basis = reason?.line ?? (decision?.reason.trim() ? `기록에는 ‘${decision.reason}’라고 적혀 있어요.` : "");
  const lines: string[] = [];
  if (observation) {
    const prefix = source[observation.evidence.medium];
    const observed = observationText(observation);
    const sameTarget = decision?.target === observation.target;
    const knownPowerActor = observation.signal === "tv_on" && ["resident", "performer", "agent"].includes(observation.actor);
    const covered = sameTarget && reason?.covered?.includes(observation.signal) && !knownPowerActor && !prefix;
    if (!covered) {
      lines.push(prefix + observed);
      if (sameTarget && observed === basis) basis = "";
    }
  }
  if (decision) {
    if (basis) lines.push(basis);
    lines.push(intention[decision.action]);
  }
  return lines.length ? lines : ["첫 관찰을 기다리고 있어요."];
}

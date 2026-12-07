import { useLayoutEffect, useState } from "react";
import { STEP_LABEL } from "../../../src/act/labels";
import type { CameraTrackWalk } from "../../../src/contract/camera-track";
import type { RobotState } from "../../../src/contract/machines";
import type { PlanView } from "../../../src/contract/plan";
import type { SessionPoint } from "./manual-timeline";

function movement(state: RobotState["state"], label?: string): CameraTrackWalk["to"] | undefined {
  if (state === "return_room") return "standby";
  if (state !== "move" && state !== "run") return;
  if (label === STEP_LABEL.goTable) return "table";
  if (label === STEP_LABEL.goSink) return "sink";
}

function knownAction(state: RobotState["state"], label?: string): boolean {
  return state === "move" || state === "return" || state === "return_room" ||
    (state === "run" && (label === STEP_LABEL.pickCup || label === STEP_LABEL.placeCup || !!movement(state, label)));
}

export function liveRobotActs(robot: RobotState | null, plan: PlanView | null) {
  if (!robot) return false;
  if (plan && plan.id === robot.step?.plan_id && (plan.dryRun || plan.origin === "mock")) return false;
  if (knownAction(robot.state, robot.step?.label)) return true;
  if (robot.state !== "run" || !robot.step || plan?.id !== robot.step.plan_id ||
    plan.status !== "running") return false;
  const step = plan.steps[robot.step.number - 1];
  return step?.status === "active" && (step.kind === "move" || step.kind === "act" || step.kind === "device");
}

export function recordedRobotActs(points: readonly SessionPoint[], point: SessionPoint, ms: number, walks: readonly CameraTrackWalk[]) {
  let current: {at: number; state: RobotState["state"]; label?: string} | undefined;
  for (const row of points) {
    if (row.segment !== point.segment || row.playback?.url !== point.playback?.url ||
      !row.playback || row.delivery?.topic !== "/robot/changes" || !row.delivery.robot_state) continue;
    const at = Math.round(row.playback.seconds * 1000);
    if (at <= ms && (!current || at >= current.at)) {
      current = {at, state: row.delivery.robot_state, label: row.delivery.step?.label};
    }
  }
  if (!current || !knownAction(current.state, current.label)) return false;
  const target = movement(current.state, current.label);
  const { at } = current;
  const registered = walks.filter(w => w.to === target);
  const walk = registered.find(w => w.toMs >= at);
  // The registered walk can begin after the command. A task step remains active through its approach and hand-off.
  return walk ? ms >= walk.fromMs && (target !== "standby" || ms < walk.toMs) : registered.length === 0;
}

export function useRobotView(automatic: boolean) {
  const [override, setOverride] = useState<{automatic: boolean; firstPerson: boolean} | null>(null);
  const firstPerson = override?.automatic === automatic ? override.firstPerson : automatic;
  useLayoutEffect(() => setOverride(null), [automatic]);
  return {firstPerson, toggle: () => setOverride({automatic, firstPerson: !firstPerson})};
}

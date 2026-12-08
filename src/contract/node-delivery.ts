import type { RobotState, RobotStep } from "./machines.js";
import type { PendingGoal } from "./goal.js";
import type { ManualEvidence } from "./manual-learning.js";
import type { EyePose } from "./events.js";
import type { SceneInput, WorldObject, WorldPerson } from "./world.js";
import type { SceneRelation } from "./observe.js";
import type { UserFsmJudgment } from "./userfsm.js";

export type SpatialFrame = Pick<ManualEvidence,"ref"|"offsetMs"> & { at_ms:number; videoRun?:string };

export interface NodeDelivery {
  event: "node_delivery";
  session: string;
  seq: number;
  from: string;
  to: string;
  topic: string;
  issued_ms: number;
  received_ms: number;
  message: string;
  observed_ms?: number;
  frame_id?: string | null;
  scene_kind?: SceneInput["kind"];
  /** 장면 답(scene·closer_scene)의 관계: 주어·대상은 종류 낱말(src/world/state/scene-graph.ts). 대시보드 장면 그래프 카드가 읽는다. */
  relations?: SceneRelation[];
  /** 사용자 FSM 판단 한 번(/userfsm/happened): 고른 Trigger·근거·FSM이 한 일·판단 뒤 상태·켜진 활동·타이머 끝 시각. 대시보드 사용자 상태 카드·장면 그래프 카드 Trigger 줄·현재 판단 카드가 읽는다. */
  userfsm?: Pick<UserFsmJudgment, "trigger" | "evidence" | "sofa_viewing" | "happened" | "state" | "activities" | "timer_end_ms" | "timer_ends">;
  /** When the received message identifies a camera frame, null records that its source clip was unavailable. */
  recording?: Pick<ManualEvidence,"ref"|"offsetMs"> | null;
  camera?: EyePose | null;
  camera_source?: "video" | "localized" | "estimated";
  spatial?: {
    /** count: people in the last detection frame. since: the frame the person came into view, when it is in this source.
     *  Both let a replay hold a pose over one missed answer as the live dashboard does. Older recordings have neither. */
    person: Pick<WorldPerson,"visible"|"position"|"room_label"> & { count?: number; since?: SpatialFrame };
    objects: (Pick<WorldObject,"id"|"cls"|"position"|"surface"|"surface_label"|"status"> & {
      /** Confirmed cup place and its own source frame (the World snapshot can be newer). */
      place?: SpatialFrame & { value:string };
      gone?: SpatialFrame;
    })[];
  };
  device_id?: string;
  goal_id?: string;
  command_id?: string;
  task_id?: string;
  step_id?: string;
  /** Public Vision text on a successful socket send. A private phone prompt hides the previous caption. */
  caption?: string | null;
  robot_state?: RobotState["state"];
  step?: RobotStep | null;
  goal?: Pick<PendingGoal,"id"|"status"|"action"|"object">;
  power?: "on" | "off";
  state_source?: "camera" | "video" | "light_sensor" | "thinq" | "relay" | "twin" | "unknown";
  status?: string;
  disposition?: string;
}
export type StoredNodeDelivery = NodeDelivery & { id: number };

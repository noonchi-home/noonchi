import type { RobotState, RobotStep } from "./machines.js";
import type { PendingGoal } from "./goal.js";
import type { ManualEvidence } from "./manual-learning.js";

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
  /** When the received message identifies a camera frame, null records that its source clip was unavailable. */
  recording?: Pick<ManualEvidence,"ref"|"offsetMs"> | null;
  device_id?: string;
  goal_id?: string;
  command_id?: string;
  task_id?: string;
  step_id?: string;
  robot_state?: RobotState["state"];
  step?: RobotStep | null;
  goal?: Pick<PendingGoal,"id"|"status"|"action"|"object">;
  power?: "on" | "off";
  state_source?: "camera" | "video" | "light_sensor" | "thinq" | "relay" | "twin" | "unknown";
  status?: string;
  disposition?: string;
}
export type StoredNodeDelivery = NodeDelivery & { id: number };

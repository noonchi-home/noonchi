import type { RobotState, RobotStep } from "./machines.js";
import type { PendingGoal } from "./goal.js";
import type { ManualEvidence } from "./manual-learning.js";
import type { EyePose } from "./events.js";
import type { SceneInput, WorldObject, WorldPerson } from "./world.js";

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
  /** When the received message identifies a camera frame, null records that its source clip was unavailable. */
  recording?: Pick<ManualEvidence,"ref"|"offsetMs"> | null;
  camera?: EyePose | null;
  camera_source?: "video" | "localized" | "estimated";
  spatial?: {
    person: Pick<WorldPerson,"visible"|"position"|"room_label">;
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

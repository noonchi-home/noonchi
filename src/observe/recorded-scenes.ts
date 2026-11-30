import type { RegisteredPanel, SceneObservation, ViewingPositionReading } from "../contract/observe.js";
import type { PhoneRecordingSource } from "../contract/phone.js";
import type { DetectResult } from "./detector.js";

/** Produced by analyzeScene and the production detector on the exact JPEG sent by the recording phone. */
export interface RecordedSceneFrame {
  offsetMs: number;
  firstOffsetMs: number;
  detection: DetectResult;
  scene: SceneObservation | null;
  model: string;
  /** Exact photos in this model request, in presentation order. Older recordings may omit this receipt. */
  sceneInputs?: { offsetMs: number; jpegSha: string }[];
  registeredPanel?: RegisteredPanel;
  viewingPosition?: {device:string;anchorOffsetMs:number;reading:ViewingPositionReading};
}

export interface RecordingSceneSource extends PhoneRecordingSource {
  match(clip: string, offsetMs: number, jpegSha256: string): RecordedSceneFrame | undefined;
}

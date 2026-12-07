import type { RegisteredPanel, SceneGraph, SceneObservation, ViewingPositionReading } from "../contract/observe.js";
import type { PhoneRecordingSource } from "../contract/phone.js";
import type { DetectResult } from "./detector.js";

/** Produced by askSceneGraph and the production detector on the exact JPEG sent by the recording phone. Playback reads the graph with the same reader as live answers. */
export interface RecordedSceneFrame {
  offsetMs: number;
  firstOffsetMs: number;
  detection: DetectResult;
  graph: SceneGraph | null;
  model: string;
  /** How long the scene model took for this answer (ms), measured when the cache was made. */
  latencyMs?: number;
  /** Exact photos in this model request, in presentation order. Older recordings may omit this receipt. */
  sceneInputs?: { offsetMs: number; jpegSha: string }[];
  registeredPanel?: RegisteredPanel;
  reviewedTvAttention?: SceneObservation["reviewed_tv_attention"];
  viewingPosition?: {device:string;anchorOffsetMs:number;reading:ViewingPositionReading};
}

export interface RecordingSceneSource extends PhoneRecordingSource {
  match(clip: string, offsetMs: number, jpegSha256: string): RecordedSceneFrame | undefined;
}

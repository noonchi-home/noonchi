import type { Body } from "../bus/index.js";
import type { CameraInput, ManualEvidence } from "../contract/manual-learning.js";
import { cameraSource } from "../shared/manual-learning.js";

type PowerChange = Body<"/device/changes">;
type Source = NonNullable<PowerChange["note"]["source"]>;
type CameraAt = (observed: number) => CameraInput | undefined;

function observedAt(state: PowerChange["state"], vision: boolean | undefined) {
  return vision ? state.vision?.evidence?.power?.seenAt : Date.parse(state.readback?.at ?? state.updatedAt);
}

/** Resolve the source before publishing a device change so every receiver sees the same provenance. */
export function powerInputSource(state: PowerChange["state"], source: Source, cameraAt: CameraAt): Source {
  if (source !== "camera") return source;
  const at = observedAt(state, state.vision?.applied);
  return at !== undefined && Number.isFinite(at) ? cameraAt(at)?.source ?? "unknown" : "unknown";
}

/** Camera observations may establish what the screen showed without a correlated actuator command. */
export function observedPower({ state, note }: Body<"/device/changes">) {
  const source = note.source;
  if (!source || source === "unknown") return null;
  const power = state.twin.power;
  if (power !== "on" && power !== "off") return null;
  const proof = state.vision?.evidence?.power;
  const stamp = note.power;
  const camera = cameraSource(source) && state.vision?.applied;
  if (camera ? !proof?.explicit || state.vision?.twin.power !== power : stamp?.power !== power) return null;
  const observed = observedAt(state, camera);
  if (observed === undefined || !Number.isFinite(observed)) return null;
  const status = source === "twin" ? "simulated" : source === "video" ? "observed" : "confirmed";
  const recording = camera ? undefined : state.readback?.recording;
  return { power, source, status, observed, commandId:camera || source === "video" ? null : stamp?.command_id ?? null,
    ...(recording ? { recording: { ...recording } } : {}) } as const;
}

/** The source published with the power transition must match the original camera frame.
 *  A device reading replayed from a recording (readback.recording) is evidence at that recording position, as a recorded camera frame is;
 *  recordedAt binds it to the playback run and refuses a position that is not being played. A live reading has no recording position. */
export function powerEvidence(fact: NonNullable<ReturnType<typeof observedPower>>, liveRef: string,
  cameraAt: CameraAt, recordedAt?: (at: { ref: string; offsetMs: number }) => ManualEvidence | null): ManualEvidence | null {
  if (cameraSource(fact.source)) {
    const input = cameraAt(fact.observed);
    return input?.source === fact.source ? input.evidence : null;
  }
  if ("recording" in fact && fact.recording) return recordedAt?.(fact.recording) ?? null;
  return {ref:liveRef, offsetMs:fact.observed, medium:fact.source === "twin" ? "simulated" : "device"};
}

export function sawRemoteOff(state: PowerChange["state"], evidence: ManualEvidence, cameraAt: CameraAt): boolean {
  const proof = state.vision?.evidence?.power;
  if (!state.vision?.applied || state.vision.twin.power !== "off" || !proof?.explicit || proof.remoteOffAt === undefined) return false;
  const operation = cameraAt(proof.remoteOffAt)?.evidence;
  const confirmed = cameraAt(Date.parse(state.vision.at))?.evidence;
  return !!operation && !!confirmed && operation.medium === evidence.medium && confirmed.medium === evidence.medium
    && operation.ref === evidence.ref && confirmed.ref === evidence.ref
    && operation.offsetMs >= evidence.offsetMs && confirmed.offsetMs >= operation.offsetMs;
}

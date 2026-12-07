import type { CameraTrack } from "../../../src/contract/camera-track";
import type { EyePose } from "../../../src/contract/events";
import { TRACK_SEG_MS } from "../../../src/shared/track-segment";
import type { nativePoseAt } from "./native-pose";

type Angles = Pick<EyePose, "yaw_deg" | "pitch_deg">;

// The 09 calibration's sustained turns reach 106°/s yaw and 67°/s pitch.
const YAW_RATE = 120;
const PITCH_RATE = 90;

export function unwrapYaw(previous: number, yaw: number) {
  return previous + (((yaw - previous) % 360 + 540) % 360 - 180);
}

export function gazeTurn(at: number, from: Angles, target: Angles, intervalMs: number) {
  const yawMs = target.yaw_deg === from.yaw_deg ? 0 : Math.max(intervalMs, Math.abs(target.yaw_deg - from.yaw_deg) * 1000 / YAW_RATE);
  const pitchMs = target.pitch_deg === from.pitch_deg ? 0 : Math.max(intervalMs, Math.abs(target.pitch_deg - from.pitch_deg) * 1000 / PITCH_RATE);
  return { at, from, target, yawMs, pitchMs, end: at + Math.max(yawMs, pitchMs) };
}

type Turn = ReturnType<typeof gazeTurn>;
function angleAt(a: number, b: number, elapsed: number, duration: number) {
  if (elapsed <= 0) return a;
  if (elapsed >= duration) return b;
  return a + (b - a) * elapsed / duration;
}
export function gazeAnglesAt(turn: Turn, ms: number): Angles {
  const elapsed = ms - turn.at;
  return {
    yaw_deg: angleAt(turn.from.yaw_deg, turn.target.yaw_deg, elapsed, turn.yawMs),
    pitch_deg: angleAt(turn.from.pitch_deg, turn.target.pitch_deg, elapsed, turn.pitchMs),
  };
}
export function gazeEyeAt<T extends EyePose>(eye: T, turn: Turn, ms: number): T {
  const angles = gazeAnglesAt(turn, ms);
  return { ...eye, yaw_deg: (angles.yaw_deg % 360 + 360) % 360, pitch_deg: angles.pitch_deg };
}

/** Index by the raw observation time returned by nativePoseAt, including after a seek. */
export function recordedGaze(track: CameraTrack | null) {
  const changed = new Map<number, Turn>();
  const points = track?.points;
  if (!points?.length) return changed;
  let raw: Angles = points[0]!;
  let shown: Angles = raw;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const dt = b.ms - a.ms;
    // nativePoseAt holds the previous observation across an entirely missing calibration segment.
    if (Math.floor(b.ms / TRACK_SEG_MS) - Math.floor(a.ms / TRACK_SEG_MS) > 1) {
      changed.set(a.ms, gazeTurn(a.ms, shown, raw, 0));
      raw = shown = b;
      continue;
    }
    const target = { yaw_deg: unwrapYaw(raw.yaw_deg, b.yaw_deg), pitch_deg: b.pitch_deg };
    const turn = gazeTurn(a.ms, shown, target, dt);
    if (turn.yawMs > dt || turn.pitchMs > dt || shown.yaw_deg !== raw.yaw_deg || shown.pitch_deg !== raw.pitch_deg) {
      changed.set(a.ms, turn);
    }
    shown = gazeAnglesAt(turn, b.ms);
    raw = target;
  }
  if (shown.yaw_deg !== raw.yaw_deg || shown.pitch_deg !== raw.pitch_deg) {
    const last = points[points.length - 1]!;
    changed.set(last.ms, gazeTurn(last.ms, shown, raw, 0));
  }
  return changed;
}

export function recordedPovEye(sample: ReturnType<typeof nativePoseAt>, turns: ReadonlyMap<number, Turn>) {
  const turn = turns.get(sample.phoneTimesMs[0]!);
  return sample.pose && turn && sample.phoneMs !== null ? gazeEyeAt(sample.pose, turn, sample.phoneMs) : sample.pose;
}

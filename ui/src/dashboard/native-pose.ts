import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track.ts";
import { along, CLOID, gap, type CloidPose, type XZ } from "../../../src/layout/browser.ts";
import { TRACK_SEG_MS } from "../../../src/shared/track-segment.ts";
import { sourceDirectionAt } from "./source-direction";

export type NativeCalibration = { replay: CameraTrackReplay; track: CameraTrack | null; filmSha?: string | null };
type SavedReplay = Required<CameraTrackReplay> & {
  use: "video";
  walks: (CameraTrackReplay["walks"][number] & { path: XZ[] })[];
};

export interface ArchivedNativeCalibration extends NativeCalibration {
  ok: true;
  track: CameraTrack;
  replay: SavedReplay;
  placement: {
    title: string; source: string; look_at: XZ;
    track: SavedReplay["use"]; position: XZ; yawDeg: number;
    walks: SavedReplay["walks"]; yawLead: SavedReplay["yawLead"];
  };
}

type Status = "registered" | "interpolated" | "last-known" | "unknown";

interface PositionSample {
  position: XZ | null;
  status: Status;
  positionSource: string | null;
  positionTimesMs: number[];
  route: XZ[] | null;
  leg: XZ[] | null;
}

function positionAt(replay: CameraTrackReplay | undefined, ms: number): PositionSample {
  let position = replay?.start ?? null;
  let source = position ? "placements.json#position" : null;
  let at = 0;
  let connected = position !== null;
  for (const [index, walk] of (replay?.walks ?? []).entries()) {
    if (ms < walk.fromMs) break;
    const end = walk.path?.at(-1);
    if (!walk.path || !end) {
      connected = false;
      continue;
    }
    const pathSource = "placements.json#walks[" + index + "].path";
    if (ms >= walk.toMs) {
      position = end;
      at = walk.toMs;
      source = pathSource;
      connected = true;
      continue;
    }
    // A missing preceding leg leaves no evidenced origin for this interpolation.
    if (!position || !connected) break;
    const first = walk.path[0]!;
    const leg = position[0] === first[0] && position[1] === first[1] ? walk.path : [position, ...walk.path];
    const length = leg.slice(1).reduce((sum, point, i) => sum + gap(leg[i]!, point), 0);
    const step = along(leg, length * (ms - walk.fromMs) / (walk.toMs - walk.fromMs));
    return {
      position: step.at, status: ms === walk.fromMs ? "registered" : "interpolated",
      positionSource: pathSource, positionTimesMs: [walk.fromMs, walk.toMs],
      route: [step.at, ...step.rest], leg,
    };
  }
  return {
    position, status: !position ? "unknown" : ms === at ? "registered" : "last-known",
    positionSource: source, positionTimesMs: position ? [at] : [], route: null, leg: null,
  };
}

function leadAt(table: CameraTrackReplay["yawLead"], ms: number): number {
  if (!table?.length) return 0;
  const i = table.findIndex(([at]) => at >= ms);
  if (i < 0) return table[table.length - 1]![1];
  const [b, y] = table[i]!;
  if (i === 0) return y;
  const [a, x] = table[i - 1]!;
  return x + (y - x) * (ms - a) / (b - a);
}

interface PhoneSample {
  yaw_deg: number;
  pitch_deg: number;
  height_m: number;
  times: number[];
  status: Status;
}

function phoneAt(points: CameraTrack["points"], ms: number): PhoneSample | null {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid]!.ms <= ms) lo = mid + 1;
    else hi = mid;
  }
  const a = points[lo - 1], b = points[lo];
  if (!a) return null;
  if (ms === a.ms || !b || Math.floor(b.ms / TRACK_SEG_MS) - Math.floor(a.ms / TRACK_SEG_MS) > 1) {
    return { yaw_deg: a.yaw_deg, pitch_deg: a.pitch_deg, height_m: a.height_m,
      times: [a.ms], status: ms === a.ms ? "registered" : "last-known" };
  }
  const f = (ms - a.ms) / (b.ms - a.ms);
  const turn = ((((b.yaw_deg - a.yaw_deg) % 360) + 540) % 360) - 180;
  return {
    yaw_deg: ((a.yaw_deg + f * turn) % 360 + 360) % 360,
    pitch_deg: a.pitch_deg + (b.pitch_deg - a.pitch_deg) * f,
    height_m: a.height_m + (b.height_m - a.height_m) * f,
    times: [a.ms, b.ms], status: "interpolated",
  };
}

type DirectionKind = "source-video" | "phone" | "placement";

/** Registered polyline on the film clock with source-film direction where calibrated. */
export function nativePoseAt(calibration: NativeCalibration | null, ms: number) {
  const data = calibration?.replay.use === "video" && Number.isFinite(ms) && ms >= 0 ? calibration : null;
  const sample = positionAt(data?.replay, ms);
  const source = data && sourceDirectionAt(data.filmSha ?? data.track?.sha ?? null, ms);
  const phoneMs = data && !source ? ms + leadAt(data.replay.yawLead, ms) : null;
  const phone = data?.track ? phoneAt(data.track.points, phoneMs ?? ms) : null;
  const direction = source ?? phone;
  const yawDeg = direction?.yaw_deg ?? data?.replay.startYaw ?? null;
  const directionKind: DirectionKind | null = source ? "source-video" : phone ? "phone" :
    yawDeg === null ? null : "placement";
  const pose: CloidPose | null = sample.position && direction ? {
    position: sample.position, yaw_deg: direction.yaw_deg, pitch_deg: direction.pitch_deg,
    height_m: phone?.height_m ?? CLOID.height_m,
  } : null;
  return {
    ...sample, pose, yawDeg, phoneMs, phoneTimesMs: source ? [] : phone?.times ?? [], directionKind,
    directionSource: source?.source ?? (phone && data?.track ? data.track.sha + ".track.json" :
      yawDeg === null ? null : "placements.json#yawDeg"),
    directionStatus: direction?.status ?? (yawDeg === null ? "unknown" : ms === 0 ? "registered" : "last-known"),
    moving: sample.leg !== null || (source?.moving ?? phone?.status === "interpolated"),
  };
}

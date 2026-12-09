import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track.ts";
import { along, CLOID, gap, type CloidPose, type XZ } from "../../../src/layout/browser.ts";
import { TAKE09_WORK_HEADINGS } from "../../../src/shared/take09-calibration.ts";
import { TRACK_SEG_MS } from "../../../src/shared/track-segment.ts";
import { REGISTERED_SOURCE_FILM, sourceDirectionAt } from "./source-direction";

/**
 * body: the robot's body turns along each walk and pivots at its corners, which takes part of the walk's time.
 * Without it the position moves evenly along the walk. Left out, only the film with a source-direction calibration has a body.
 */
export type NativeCalibration = { replay: CameraTrackReplay; track: CameraTrack | null; filmSha?: string | null; body?: boolean };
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
type Chassis = { yawDeg: number; motion: "idle" | "turn" | "drive" };

interface PositionSample {
  position: XZ | null;
  status: Status;
  positionSource: string | null;
  positionTimesMs: number[];
  route: XZ[] | null;
  leg: XZ[] | null;
  chassis: Chassis | null;
}

const wrap = (degrees: number) => (degrees % 360 + 360) % 360;
const signedTurn = (from: number, to: number) => wrap(to - from + 180) - 180;
const heading = ([x,z]: XZ, [a,b]: XZ) => wrap(Math.atan2(b-z,a-x) * 180 / Math.PI);
const turnTime = (degrees: number) => degrees === 0 ? 0 : Math.max(240, Math.abs(degrees) * 9);

function pivot(yaw: number, degrees: number, elapsed: number, duration: number): Chassis {
  if (elapsed >= duration) return {yawDeg:wrap(yaw + degrees),motion:"idle"};
  const t = Math.max(0, elapsed / duration);
  return {yawDeg:wrap(yaw + degrees * t * t * (3 - 2 * t)),motion:"turn"};
}

function routeSegments(leg: XZ[]) {
  return leg.slice(1).flatMap((to, index) => {
    const from = leg[index]!;
    const distance = gap(from,to);
    return distance > 0 ? [{from,to,distance,yaw:heading(from,to)}] : [];
  });
}

function chassisOnRoute(leg: XZ[], initialYaw: number, elapsed: number, duration: number) {
  let yaw = initialYaw;
  const segments = routeSegments(leg).map(segment => {
    const turn = signedTurn(yaw,segment.yaw);
    yaw = segment.yaw;
    return {...segment,turn,turnMs:turnTime(turn)};
  });
  const distance = segments.reduce((sum,part) => sum + part.distance,0);
  const turns = segments.reduce((sum,part) => sum + part.turnMs,0);
  const turnScale = turns > 0 ? Math.min(1,duration * .36 / turns) : 1;
  const driveMs = duration - turns * turnScale;
  yaw = initialYaw;
  for (const [index,part] of segments.entries()) {
    const turnMs = part.turnMs * turnScale;
    if (elapsed < turnMs) return {at:part.from,rest:segments.slice(index).map(segment => segment.to),chassis:pivot(yaw,part.turn,elapsed,turnMs)};
    elapsed -= turnMs;
    const travelMs = driveMs * part.distance / distance;
    if (elapsed < travelMs) {
      const [x,z] = part.from, [a,b] = part.to;
      const t = elapsed / travelMs;
      const at: XZ = [x+(a-x)*t,z+(b-z)*t];
      const chassis: Chassis = {yawDeg:part.yaw,motion:"drive"};
      return {at,rest:segments.slice(index).map(segment => segment.to),chassis};
    }
    elapsed -= travelMs;
    yaw = part.yaw;
  }
  const chassis: Chassis = {yawDeg:yaw,motion:"idle"};
  return {at:leg.at(-1)!,rest:[],chassis};
}

function positionAt(replay: CameraTrackReplay | undefined, ms: number, film: string | null, body: boolean): PositionSample {
  let position = replay?.start ?? null;
  let source = position ? "placements.json#position" : null;
  let at = 0;
  let connected = position !== null;
  // The body starts facing the way the film was shot from (placements.json yawDeg) and turns along each walk.
  let workYaw = body ? replay?.startYaw ?? null : null;
  let arrivalYaw = workYaw;
  const station = (time: number) => {
    if (arrivalYaw === null || workYaw === null) return null;
    const degrees = signedTurn(arrivalYaw,workYaw);
    return pivot(arrivalYaw,degrees,time-at,turnTime(degrees));
  };
  for (const [index, walk] of (replay?.walks ?? []).entries()) {
    if (ms < walk.fromMs) break;
    const end = walk.path?.at(-1);
    if (!walk.path || !end) {
      connected = false;
      continue;
    }
    const pathSource = "placements.json#walks[" + index + "].path";
    const first = walk.path[0]!;
    const leg = position && gap(position,first) > 0 ? [position,...walk.path] : walk.path;
    if (ms >= walk.toMs) {
      if (workYaw !== null) {
        arrivalYaw = routeSegments(leg).at(-1)?.yaw ?? workYaw;
        workYaw = walk.to === "standby"
          ? sourceDirectionAt(film,walk.toMs)?.yaw_deg ?? arrivalYaw
          : TAKE09_WORK_HEADINGS[walk.to];
      }
      position = end;
      at = walk.toMs;
      source = pathSource;
      connected = true;
      continue;
    }
    // A missing preceding leg leaves no evidenced origin for this interpolation.
    if (!position || !connected) break;
    const start = station(walk.fromMs);
    const elapsed = ms - walk.fromMs, duration = walk.toMs - walk.fromMs;
    const step = start ? chassisOnRoute(leg,start.yawDeg,elapsed,duration) : {
      ...along(leg,leg.slice(1).reduce((sum,point,i) => sum + gap(leg[i]!,point),0) * elapsed / duration),chassis:null,
    };
    return {
      position: step.at, status: ms === walk.fromMs ? "registered" : "interpolated",
      positionSource: pathSource, positionTimesMs: [walk.fromMs, walk.toMs],
      route: [step.at, ...step.rest], leg, chassis:step.chassis,
    };
  }
  return {
    position, status: !position ? "unknown" : ms === at ? "registered" : "last-known",
    positionSource: source, positionTimesMs: position ? [at] : [], route: null, leg: null,
    chassis:position ? station(ms) : null,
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

/** 영상 시각 ms에 녹화된 폰(WebXR) 자세: 두 기록 사이는 고르게 잇고, 기록이 빈 구간에서는 앞 기록을 둔다. 첫 기록 전이면 null. */
export function phoneAt(points: CameraTrack["points"], ms: number): PhoneSample | null {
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
  const film = data?.filmSha ?? data?.track?.sha ?? null;
  const sample = positionAt(data?.replay, ms, film, data?.body ?? film === REGISTERED_SOURCE_FILM);
  const source = data && sourceDirectionAt(film, ms);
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
    moving: sample.leg !== null || sample.chassis?.motion === "turn" || (source?.moving ?? phone?.status === "interpolated"),
  };
}

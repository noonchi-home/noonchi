// 폰 보정 기록의 구간 시작 자리: 좁은 방에서 영상을 구간으로 나눠 구간마다 다시 서서 찍을 때, 그 구간이 이어 붙을 자리·방향.
// 서버 구간 시작(src/phone/sync/track.ts)과 보정 화면(ui/src/setup/CalibrateApp.tsx)이 같은 규칙을 쓴다.
import type { CameraTrackPoint, CameraTrackSegment, CameraTrackVideo } from "../contract/camera-track.js";

/** 구간(칸) 길이(ms): 보정 화면이 한 번에 따라 하는 영상 길이. 녹화 재생은 칸마다 기록이 있는지 본다. */
export const TRACK_SEG_MS = 20000;

/** 영상 시각 ms가 든 칸([k·20초, (k+1)·20초))에 기록 점이 하나라도 있는지. */
export function segmentHasPoints(points: readonly CameraTrackPoint[], ms: number): boolean {
  const from = Math.floor(Math.max(0, ms) / TRACK_SEG_MS) * TRACK_SEG_MS;
  return points.some((p) => p.ms >= from && p.ms < from + TRACK_SEG_MS);
}

/** 영상 시각 ms의 구간 시작 자리: ms 이하의 마지막 기록 점. 영상 처음(ms 0 이하)이거나 그런 점이 없으면 영상 시작 자리(ms null), 그것도 없으면 null. */
export function segmentStart(points: readonly CameraTrackPoint[], start: CameraTrackVideo["start"], ms: number): CameraTrackSegment | null {
  let at: CameraTrackPoint | null = null;
  if (ms > 0) for (const p of points) if (p.ms <= ms && (!at || p.ms > at.ms)) at = p;
  if (at) return { ms: at.ms, position: [at.position[0], at.position[1]], yaw_deg: at.yaw_deg };
  return start ? { ms: null, position: [start.position[0], start.position[1]], yaw_deg: start.yaw_deg } : null;
}

// 녹화 재생 트윈의 클로이드가 영상별 카메라 길(폰 보정 기록, GET /api/phone/camera-track/<sha>)을 따라가는 자세(순수 함수).
// 길이 있으면 자동 걷기(cloid-walk.ts)보다 먼저 쓴다: 점 사이 자리·숙임·높이는 선형, 방향은 짧은 쪽으로 돈다.
// 이동 단계(식탁·싱크대로 가기) 동안 남은 길(route: 지금 길 자세 → 앞자리)과 이동 길 전체(leg: 단계 시작 때 길 자세 → 앞자리)는
// 자동 걷기처럼 격자 길이다. 길이 없으면 자동 걷기 그대로.
// video에 보정 시작점·경로·방향 시차가 저장되어 있으면 nativePoseAt이 원본 기준점과 폰 시각을 사용한다.
// 그 밖의 재생 설정(replay, placements.json track): pose는 위 그대로, yaw는 자리를 명령대로 걷기 길(cloidAt)로, video는 영상 시각 걷기(cloidTimed)로 정하고
// 방향만 길에서 쓴다(숙임 · 높이는 걷기 값). 길이 없거나 그 시각의 20초 칸(보정 화면 칸)에 기록 점이 없으면 방향도 걷기 길.
// 폰이 처음 자리에 서 있기만 한 영상(08 타이머 뒤 복귀)은 로봇이 이동 명령을 받아도 제자리에 있다(영상 속 로봇이 움직이지 않는다).
// 받은 이동 명령은 취소될 때까지 가려던 길(planned)로만 그린다.
import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track.ts";
import { segmentHasPoints } from "../../../src/shared/track-segment.ts";
import { nativePoseAt } from "./native-pose";
import { cloidAt, cloidPlan, cloidTimed, type CloidAt, type CloidMove, type CloidPose, type CloidWay } from "./cloid-walk";

type XZ = [number, number];
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
/** a → b 짧은 쪽 회전의 f 자리(0~360). */
const turn = (a: number, b: number, f: number) => {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + d * f) % 360) + 360) % 360;
};
const poseOf = (p: CameraTrack["points"][number]): CloidPose =>
  ({ position: [p.position[0], p.position[1]], yaw_deg: p.yaw_deg, pitch_deg: p.pitch_deg, height_m: p.height_m });

/** 영상 시각 ms의 길 자세. 첫 점 앞은 첫 점, 마지막 점 뒤는 마지막 점. 점이 없으면 null. */
export function trackPose(track: CameraTrack, ms: number): CloidPose | null {
  const pts = track.points;
  if (!pts.length) return null;
  if (ms <= pts[0]!.ms) return poseOf(pts[0]!);
  const last = pts[pts.length - 1]!;
  if (ms >= last.ms) return poseOf(last);
  const i = pts.findIndex((p) => p.ms > ms);
  const a = pts[i - 1]!, b = pts[i]!;
  const f = (ms - a.ms) / (b.ms - a.ms);
  return {
    position: [lerp(a.position[0], b.position[0], f), lerp(a.position[1], b.position[1], f)],
    yaw_deg: turn(a.yaw_deg, b.yaw_deg, f), pitch_deg: lerp(a.pitch_deg, b.pitch_deg, f), height_m: lerp(a.height_m, b.height_m, f),
  };
}

const gap = (a: XZ, b: XZ) => Math.hypot(b[0] - a[0], b[1] - a[1]);

const POSE: CameraTrackReplay = { use: "pose", walks: [] };

/** 폰이 영상 내내 첫 자리에서 이 거리(m) 안에 있었으면 서 있기만 한 것으로 본다(보정 흔들림은 20cm 안팎, 걸은 영상은 1m 넘게 움직인다). */
const STILL_M = .5;
const stays = new WeakMap<CameraTrack, boolean>();
function phoneStays(track: CameraTrack): boolean {
  let still = stays.get(track);
  if (still === undefined) {
    const first = track.points[0];
    still = !!first && track.points.every((p) => gap(first.position, p.position) <= STILL_M);
    stays.set(track, still);
  }
  return still;
}

/** 그 시각 클로이드. moving: 자세가 바뀌는 중(영상 내보내기가 매 프레임 찍는다). 길도 시작 자리도 없으면 null.
 *  walkEye: yaw · video 설정에서 방향까지 걷기 길인 자세(트윈 맞춤 자리용: 폰 방향이 흔들려도 보기가 흔들리지 않는다). 시작 자리나 걷기 길이 없으면 pose처럼 쓴다. */
export function cloidNow({ start, moves, way, track, ms, replay = POSE }: {
  start: { position: XZ; yaw_deg: number } | null; moves: readonly CloidMove[]; way: CloidWay | null; track: CameraTrack | null; ms: number;
  replay?: CameraTrackReplay;
}): (CloidAt & { moving: boolean; walkEye?: CloidPose; planned?: boolean }) | null {
  if (replay.use === "video" && (replay.start || replay.yawLead || replay.walks.some(w => w.path))) {
    const { pose, route, leg, moving } = nativePoseAt({ replay, track }, ms);
    return pose ? { eye: pose, route, leg, moving } : null;
  }
  const eye = track ? trackPose(track, ms) : null;
  const turning = !!track && !!eye && ms >= track.points[0]!.ms && ms <= track.points[track.points.length - 1]!.ms;
  if (replay.use === "yaw" && start && way && track && phoneStays(track)) {
    // 영상 속 로봇(폰)은 처음 자리를 떠나지 않았다: 트윈 로봇도 제자리에서 폰 방향을 보고, 받은 이동 명령은 취소될 때까지 가려던 길로만 그린다
    const plan = cloidPlan(start.position, moves, way, ms, replay.plans);
    const at = cloidAt(start, [], way, ms);
    return { eye: { ...at.eye, yaw_deg: eye && segmentHasPoints(track.points, ms) ? eye.yaw_deg : at.eye.yaw_deg },
      route: plan, leg: plan, moving: false, planned: !!plan };
  }
  if (replay.use !== "pose" && start && way) {
    const at = replay.use === "video" ? cloidTimed(start, replay.walks, way, ms) : cloidAt(start, moves, way, ms);
    const left = !!at.route || gap(at.eye.position, start.position) > 1e-6;
    const yaw = eye && segmentHasPoints(track!.points, ms) && !(left && phoneStays(track!)) ? eye.yaw_deg : at.eye.yaw_deg;
    return { ...at, eye: { ...at.eye, yaw_deg: yaw }, walkEye: at.eye, moving: !!at.route || turning };
  }
  if (track && eye) {
    const m = [...moves].reverse().find((x) => x.atMs <= ms && (x.endMs === null || ms < x.endMs));
    const from = m && trackPose(track, m.atMs);
    const place = m && from && way ? way.place(m.target, from.position) : null;
    if (!place || !from || !way) return { eye, route: null, leg: null, moving: turning };
    const grid = (a: XZ, b: XZ) => {
      const path = (way.route(a, b) ?? [a, b]).filter((p, i, all) => i === 0 || gap(all[i - 1]!, p) > 1e-9);
      return path.length > 1 ? path : null;
    };
    return { eye, route: grid(eye.position, place.stop), leg: grid(from.position, place.stop), moving: turning };
  }
  if (!start || !way) return null;
  const at = cloidAt(start, moves, way, ms);
  return { ...at, moving: !!at.route };
}

const FILM = /^\/api\/manual-learning\/video\/([a-f0-9]{64})\.mp4$/;
/** 지금 영상의 sha와 영상 시각(ms): 영상 내보내기면 내보내기 시각, 아니면 재생 자리 초. */
export function filmAt(session: { exportTime?: number; point: { playback?: { url: string; seconds: number } } }): { sha: string | null; ms: number | null } {
  const playback = session.point.playback;
  const sha = playback ? FILM.exec(playback.url)?.[1] ?? null : null;
  const ms = session.exportTime ?? (playback ? Math.round(playback.seconds * 1000) : null);
  return { sha, ms };
}

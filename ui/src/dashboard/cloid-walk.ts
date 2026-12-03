// 녹화 재생 트윈의 클로이드 자세(순수 함수). 영상 실행 기록에는 프레임 카메라 자리가 없을 수 있어,
// 그 실행의 시작 자리(phone-start.json)와 로봇 상태 변경(/robot/changes)의 이동 단계로 자리를 정한다.
// 이동 단계(STEP_LABEL.goTable·goSink)가 시작되면 지금 자리에서 대상 가구 앞자리(stations.json surface_fronts)까지
// 격자 길(src/layout/walk-grid.ts gridRoute)을 따라 CLOID.walk_mps로 걷고, 닿으면 그 앞자리의 look_at을 본다.
// 다음 로봇 상태 변경이 먼저 오면 그 시각에 앞자리로 옮긴다. 그 순간까지 받은 전달만 쓴다(앞날의 변경은 모른다).
// 영상 시각 걷기(cloidTimed): 명령 대신 영상 속 카메라가 움직인 때(placements.json walks)에만 같은 앞자리 · 방 대기 자리로 걷는다.
// 평면 규칙: x 오른쪽, y 아래, 방향 0 = +x, 90 = +y.
import type { CameraTrackWalk } from "../../../src/contract/camera-track.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { SceneJson } from "../../../src/contract/layout.ts";
import type { StationMap } from "../../../src/contract/stations.ts";
import { STEP_LABEL } from "../../../src/act/labels.ts";
import { gridRoute, moveStop, walkWay } from "../../../src/layout/browser.ts";

type XZ = [number, number];

/** 폰 눈 높이(m)·숙임(도)은 01번 실행 기록의 카메라 값이다. walk_mps: 이동 단계에서 걷는 빠르기(m/s). */
export const CLOID = { height_m: 1.15, pitch_deg: -10, walk_mps: 0.8 } as const;

/** 이동 단계 하나: 영상 시각(ms) 시작·끝(모르면 null)과 대상 가구. */
export interface CloidMove { atMs: number; endMs: number | null; target: "table" | "sink" }
/** 대상 가구 앞자리(stop)와 닿은 뒤 볼 곳(look). */
export interface CloidPlace { stop: XZ; look: XZ }
export interface CloidWay {
  /** near에서 갈 대상 가구 앞자리. 모르면 null. */
  place(target: CloidMove["target"], near: XZ): CloidPlace | null;
  /** from → to 격자 길(양 끝 포함). 못 찾으면 null이고 그때는 곧은 선으로 걷는다. */
  route(from: XZ, to: XZ): XZ[] | null;
  /** 그 방 대기 자리(stations.json roles standby, 계획 선과 같은 moveStop). 모르면 null. */
  standby?(room: string): XZ | null;
}
export interface CloidPose { position: XZ; yaw_deg: number; height_m: number; pitch_deg: number }
/** 그 시각의 자세. 걷는 중이면 지금 자리부터 앞자리까지 남은 길(route)과 그 이동 길 전체(leg, 처음 ~ 앞자리: 걷는 동안 바뀌지 않는다), 아니면 둘 다 null. */
export interface CloidAt { eye: CloidPose; route: XZ[] | null; leg: XZ[] | null }

const TARGETS: ReadonlyMap<string, CloidMove["target"]> = new Map([[STEP_LABEL.goTable, "table"], [STEP_LABEL.goSink, "sink"]]);

/** 장면(가구·stations.json)의 걷기 길: 앞자리는 계획 선(src/agent/planShape.ts)과 같은 moveStop, 볼 곳은 그 앞자리의 look_at(없으면 가구 자리). */
export function cloidWay(scene: SceneJson & { stations?: StationMap }, ids: Record<CloidMove["target"], string | null>,
  roomOf: (id: string) => string | null, positionOf: (id: string) => XZ | null): CloidWay {
  const way = walkWay(scene);
  const fronts = new Map((scene.stations?.surface_fronts ?? []).map((f) => [f.surface_id, f] as const));
  return {
    place(target, near) {
      const id = ids[target];
      if (!id) return null;
      const stop = moveStop(way, id, roomOf(id), near);
      const look = fronts.get(id)?.look_at ?? positionOf(id);
      return stop && look ? { stop: [stop[0], stop[1]], look: [look[0], look[1]] } : null;
    },
    route: (from, to) => gridRoute(way.grid, way.geometry, from, to)?.map((p) => [p[0], p[1]] as XZ) ?? null,
    standby: (room) => { const p = way.standby.get(room); return p ? [p[0], p[1]] : null; },
  };
}

/** 받은 전달 중 로봇 상태 변경의 이동 단계를 영상 시각으로. clipStartMs: 그 영상 0초의 캡처 시각. 같은 변경이 여러 번 와도 하나로 센다. */
export function cloidMoves(events: readonly StoredNodeDelivery[], clipStartMs: number): CloidMove[] {
  const changes: StoredNodeDelivery[] = [];
  for (const e of events) {
    if (e.topic !== "/robot/changes" || e.robot_state === undefined) continue;
    const last = changes[changes.length - 1];
    if (last && last.issued_ms === e.issued_ms && last.robot_state === e.robot_state && last.step?.label === e.step?.label) continue;
    changes.push(e);
  }
  changes.sort((a, b) => a.issued_ms - b.issued_ms);
  const moves: CloidMove[] = [];
  changes.forEach((e, i) => {
    const target = e.step ? TARGETS.get(e.step.label) : undefined;
    if (!target) return;
    const next = changes[i + 1];
    moves.push({ atMs: e.issued_ms - clipStartMs, endMs: next ? next.issued_ms - clipStartMs : null, target });
  });
  return moves;
}

const gap = (a: XZ, b: XZ) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const yawOf = (a: XZ, b: XZ) => ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + 360) % 360;

/** 길이가 0인 구간을 뺀 꺾은선. */
function clean(path: readonly XZ[]): XZ[] {
  const out: XZ[] = [];
  for (const p of path) if (!out.length || gap(out[out.length - 1]!, p) > 1e-9) out.push(p);
  return out;
}

/** 꺾은선 위 처음부터 d m 자리, 그 구간 방향, 그 뒤 남은 꺾은 점. */
function along(path: XZ[], d: number): { at: XZ; yaw: number; rest: XZ[] } {
  let left = d;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!, b = path[i + 1]!, len = gap(a, b);
    if (left < len) {
      const f = left / len;
      return { at: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], yaw: yawOf(a, b), rest: path.slice(i + 1) };
    }
    left -= len;
  }
  const end = path[path.length - 1]!;
  return { at: end, yaw: path.length > 1 ? yawOf(path[path.length - 2]!, end) : 0, rest: [] };
}

const pose = (position: XZ, yaw: number): CloidPose => ({ position, yaw_deg: yaw, height_m: CLOID.height_m, pitch_deg: CLOID.pitch_deg });

/** 영상 시각 ms의 클로이드 자세. moves는 시작 시각 차례다. */
export function cloidAt(start: { position: XZ; yaw_deg: number }, moves: readonly CloidMove[], way: CloidWay, ms: number): CloidAt {
  let at: XZ = start.position;
  let yaw = start.yaw_deg;
  for (const m of moves) {
    if (m.atMs > ms) break;
    const place = way.place(m.target, at);
    if (!place) continue;
    const path = clean(way.route(at, place.stop) ?? [at, place.stop]);
    const total = path.slice(1).reduce((sum, q, i) => sum + gap(path[i]!, q), 0);
    const walked = ((ms - m.atMs) / 1000) * CLOID.walk_mps;
    if ((m.endMs !== null && m.endMs <= ms) || walked >= total) {
      at = place.stop;
      yaw = yawOf(place.stop, place.look);
      continue;
    }
    const step = along(path, walked);
    return { eye: pose(step.at, step.yaw), route: [step.at, ...step.rest], leg: path };
  }
  return { eye: pose(at, yaw), route: null, leg: null };
}

/** 영상 시각 ms의 클로이드 자세(영상 시각 걷기): walks(fromMs 차례)의 fromMs~toMs 동안만 앞자리 · 대기 자리까지 격자 길을 고르게 걸어 toMs에 닿는다.
 *  그 밖의 때는 서 있다. 방향은 걷는 방향(닿은 뒤에는 마지막 걸음 방향). 자리를 모르는 걷기는 건너뛴다. */
export function cloidTimed(start: { position: XZ; yaw_deg: number }, walks: readonly CameraTrackWalk[], way: CloidWay, ms: number): CloidAt {
  let at: XZ = start.position;
  let yaw = start.yaw_deg;
  for (const w of walks) {
    if (w.fromMs > ms) break;
    const stop = w.to === "standby" ? (w.room ? way.standby?.(w.room) ?? null : null) : way.place(w.to, at)?.stop ?? null;
    if (!stop) continue;
    const path = clean(way.route(at, stop) ?? [at, stop]);
    if (path.length < 2) { at = stop; continue; }
    const total = path.slice(1).reduce((sum, q, i) => sum + gap(path[i]!, q), 0);
    if (ms >= w.toMs) {
      at = stop;
      yaw = yawOf(path[path.length - 2]!, stop);
      continue;
    }
    const step = along(path, (total * (ms - w.fromMs)) / (w.toMs - w.fromMs));
    return { eye: pose(step.at, step.yaw), route: [step.at, ...step.rest], leg: path };
  }
  return { eye: pose(at, yaw), route: null, leg: null };
}

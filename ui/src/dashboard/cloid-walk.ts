// 녹화 재생 트윈의 클로이드 자세(순수 함수). 영상 실행 기록에는 프레임 카메라 자리가 없을 수 있어,
// 그 실행의 시작 자리(phone-start.json)와 로봇 상태 변경(/robot/changes)의 이동 단계로 자리를 정한다.
// 이동 단계(STEP_LABEL.goTable·goSink)가 시작되면 지금 자리에서 대상 가구 앞자리(stations.json surface_fronts)까지
// 격자 길(src/layout/walk-grid.ts gridRoute)을 따라 CLOID.walk_mps로 걷고, 닿으면 그 앞자리의 look_at을 본다.
// 다음 로봇 상태 변경이 먼저 오면 그 시각에 앞자리로 옮긴다. 그 순간까지 받은 전달만 쓴다(앞날의 변경은 모른다).
// 영상 시각 걷기(cloidTimed): 명령 대신 영상 속 카메라가 움직인 때(placements.json walks)에만 같은 앞자리 · 방 대기 자리로 걷는다.
// 평면 규칙: x 오른쪽, y 아래, 방향 0 = +x, 90 = +y.
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { STEP_LABEL } from "../../../src/act/labels.ts";
import { CLOID, along, clean, cloidTimed, cloidWay, gap, pose, yawOf, type CloidAt, type CloidPlace, type CloidPose, type CloidTarget, type CloidWay, type XZ } from "../../../src/layout/browser.ts";

// 걷기 길 · 영상 시각 걷기는 서버의 녹화 모드 대기 자리 도착과 같은 함수다(src/layout/timed-walk.ts)
export { CLOID, cloidTimed, cloidWay, type CloidAt, type CloidPlace, type CloidPose, type CloidWay };

/** 이동 단계 하나: 영상 시각(ms) 시작·끝(모르면 null)과 대상 가구. */
export interface CloidMove { atMs: number; endMs: number | null; target: CloidTarget }

const TARGETS: ReadonlyMap<string, CloidMove["target"]> = new Map([[STEP_LABEL.goTable, "table"], [STEP_LABEL.goSink, "sink"]]);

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

/** 영상 시각 ms에 진행 중인 이동 단계의 가려던 길(처음 자리 → 대상 가구 앞자리). 영상 설정의 가려던 길(plans)이 있으면 그 길, 없으면 격자 길.
 *  진행 중인 단계가 없으면 null. */
export function cloidPlan(start: XZ, moves: readonly CloidMove[], way: CloidWay, ms: number, plans?: Partial<Record<CloidTarget, readonly XZ[]>>): XZ[] | null {
  const move = [...moves].reverse().find(m => m.atMs <= ms && (m.endMs === null || ms < m.endMs));
  if (!move) return null;
  const given = plans?.[move.target];
  if (given?.length) return clean([start, ...given]);
  const place = way.place(move.target, start);
  if (!place) return null;
  const path = clean(way.route(start, place.stop) ?? [start, place.stop]);
  return path.length > 1 ? path : null;
}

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

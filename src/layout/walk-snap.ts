// 폰 눈 자리를 걷기 격자에 맞춘다(사용자 지시 2026-12-03 「바라보는 방향 말고 이동은 트윈 그리드로 보정」).
// - 자리: 가구 실제 상자(walk-grid.ts furnitureBodies, 여유 없이) 안이면 같은 방에서 가장 가까운 걷기 격자 점으로 옮긴다. 상자 밖은 그대로다
//   (식탁 옆에 붙어 선 폰처럼 걷기 여유 안이어도 옮기지 않는다).
// - 길: 앞 자리에서 이 자리로 가는 곧은 선이 가구 상자를 지나면 격자 길(gridRoute, 클로이 길과 같은 격자)의 꺾이는 점을 거친다.
// 자리만 받는다: 방향 · 높이 · 기울기는 부르는 쪽이 그대로 둔다. 폰 눈 사건 · 집 상태 눈 · 보정 기록이 이 두 함수를 쓴다(src/server/home/walking.ts eyeWalker).
import type { Vec2 } from "../contract/layout.js";
import { roomAt } from "./route.js";
import { gridRoute, throughBody, type Body, type WalkWay } from "./walk-grid.js";

/** p가 가구 실제 상자 안인가(테두리는 밖). 상자 좌표는 walk-grid.ts throughBody와 같다. */
function inBody(bodies: Body[], p: Vec2): boolean {
  return bodies.some((b) => {
    const dx = p[0] - b.p[0], dy = p[1] - b.p[1];
    return Math.abs(dx * b.cos - dy * b.sin) < b.w && Math.abs(dx * b.sin + dy * b.cos) < b.d;
  });
}

/** 가구 상자 안 자리 → 같은 방(방 밖이면 모든 방)에서 가장 가까운 걷기 격자 점. 상자 밖이면 그대로. */
export function walkSnap(way: WalkWay, p: Vec2): Vec2 {
  if (!inBody(way.grid.bodies, p)) return p;
  const { floor } = way.geometry;
  const room = roomAt(floor, p);
  const same = room ? way.grid.points.filter((q) => roomAt(floor, q) === room) : [];
  let best: Vec2 | null = null;
  for (const q of same.length ? same : way.grid.points)
    if (!best || Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(best[0] - p[0], best[1] - p[1])) best = q;
  return best ? [best[0], best[1]] : p;
}

/** from(이미 맞춘 앞 자리)에서 to로 가는 자리들: [...꺾이는 점, 맞춘 to]. 곧은 선이 가구를 지나지 않거나 격자 길이 없으면 [맞춘 to]. */
export function walkPath(way: WalkWay, from: Vec2, to: Vec2): Vec2[] {
  const end = walkSnap(way, to);
  if (!throughBody(way.grid.bodies, from, end)) return [end];
  const route = gridRoute(way.grid, way.geometry, from, end);
  return route && route.length > 1 ? route.slice(1) : [end];
}

/** 기록 점(ms 차례, 원래 값) → 걷기 격자에 맞춘 점. 자리는 walkSnap이고, 앞 점(맞춘 자리)에서 가구를 가로지르면 두 점 시각 사이에
 *  격자 길 꺾인 점을 길이 비례 정수 ms로 넣는다(그 점의 방향 · 높이 · 기울기는 다음 기록 점 값). 기록 파일은 바꾸지 않고 읽을 때 쓴다. */
export function walkPoints<P extends { ms: number; position: Vec2 }>(way: WalkWay, points: readonly P[]): P[] {
  const out: P[] = [];
  for (const p of points) {
    const prev = out.at(-1);
    const path = prev ? walkPath(way, prev.position, p.position) : [walkSnap(way, p.position)];
    const line = prev ? [prev.position, ...path] : path;
    const lens = line.slice(1).map((q, i) => Math.hypot(q[0] - line[i]![0], q[1] - line[i]![1]));
    const total = lens.reduce((a, b) => a + b, 0);
    let run = 0;
    path.slice(0, -1).forEach((q, i) => {
      run += lens[i]!;
      const ms = Math.round(prev!.ms + ((p.ms - prev!.ms) * run) / total);
      if (ms > out.at(-1)!.ms && ms < p.ms) out.push({ ...p, ms, position: [q[0], q[1]] });
    });
    out.push({ ...p, position: path.at(-1)! });
  }
  return out;
}

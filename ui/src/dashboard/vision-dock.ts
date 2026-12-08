import type { BoxSize } from "./fit";
import type { Box } from "./labels";

// Vision 화면이 트윈의 로봇 · 사람 · 말풍선 자리를 가리면 빈 모서리로 옮긴다(순수 계산).

export type Corner = "top-left" | "bottom-left" | "top-right" | "bottom-right";
/** 옮길 때 먼저 보는 차례. 자동 카메라가 왼쪽 열을 비워 두기 때문에 왼쪽 모서리가 먼저다. */
const ORDER: readonly Corner[] = ["top-left", "bottom-left", "top-right", "bottom-right"];
/** 지금 자리는 이만큼(px) 바깥까지 닿아야 가린 것으로 본다. */
const COVER_MARGIN = 8;
/** 옮겨 갈 자리는 이만큼(px) 바깥까지 비어 있어야 한다: 바로 옆에 있는 것은 곧 다시 가리게 된다. */
const CLEAR_MARGIN = 24;
/** 옮긴 뒤 이 시간(ms) 동안은 다시 옮기지 않는다. */
export const VISION_DWELL_MS = 1200;

/** 가리면 안 되는 것의 화면 자리와 무게(클수록 먼저 비킨다). */
export type Subject = Box & { weight: number };

/**
 * 바닥에 선 것이 화면에서 차지하는 자리. 바닥에서는 base(m)만큼, 꼭대기에서는 crown(m)만큼만 넓다:
 * 받침 폭으로 꼭대기까지 잡으면 머리 옆 빈 곳까지 가린 것으로 보게 된다.
 */
export function standingBox(project: (point: [number, number, number]) => { x: number; y: number },
  [x, top, z]: readonly [number, number, number], base: number, crown: number): Box {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [y, reach] of [[0, base], [top, crown]] as const) for (const dx of [-reach, reach]) for (const dz of [-reach, reach]) {
    const p = project([x + dx, y, z + dz]);
    box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x);
    box.y0 = Math.min(box.y0, p.y); box.y1 = Math.max(box.y1, p.y);
  }
  return box;
}

/** home: 왼쪽 위에 있을 때의 자리. 다른 모서리는 같은 여백으로 뒤집은 자리다. */
export function cornerBox(corner: Corner, home: Box, stage: BoxSize): Box {
  const right = corner.endsWith("right");
  const bottom = corner.startsWith("bottom");
  return {
    x0: right ? stage.width - home.x1 : home.x0, x1: right ? stage.width - home.x0 : home.x1,
    y0: bottom ? stage.height - home.y1 : home.y0, y1: bottom ? stage.height - home.y0 : home.y1,
  };
}

function covered(panel: Box, margin: number, subjects: readonly Subject[]): number {
  let total = 0;
  for (const subject of subjects) {
    const width = Math.min(panel.x1 + margin, subject.x1) - Math.max(panel.x0 - margin, subject.x0);
    const height = Math.min(panel.y1 + margin, subject.y1) - Math.max(panel.y0 - margin, subject.y0);
    if (width > 0 && height > 0) total += width * height * subject.weight;
  }
  return total;
}

export class VisionDock {
  corner: Corner = "top-left";
  private movedAt = -Infinity;

  /**
   * 지금 자리가 아무것도 가리지 않으면 그대로 둔다. 가리면 차례대로 처음 빈 모서리로, 다 막혔으면 가장 덜 가리는 모서리로 옮긴다.
   * 방금 옮겨서 아직 못 옮길 때는 다시 물어볼 때까지 남은 시간(ms)을 돌려준다.
   */
  place(now: number, home: Box, stage: BoxSize, subjects: readonly Subject[]): number | null {
    let least = covered(cornerBox(this.corner, home, stage), COVER_MARGIN, subjects);
    if (least === 0) return null;
    const wait = this.movedAt + VISION_DWELL_MS - now;
    if (wait > 0) return wait;
    let best = this.corner;
    for (const corner of ORDER) {
      if (corner === this.corner) continue;
      const cost = covered(cornerBox(corner, home, stage), CLEAR_MARGIN, subjects);
      if (cost >= least) continue;
      best = corner;
      least = cost;
      if (cost === 0) break;
    }
    if (best !== this.corner) {
      this.corner = best;
      this.movedAt = now;
    }
    return null;
  }
}

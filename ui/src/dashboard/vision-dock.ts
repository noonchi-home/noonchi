import type { BoxSize } from "./fit";
import type { Box } from "./labels";

// Vision 화면은 트윈 위쪽 두 자리(왼쪽 위 · 오른쪽 위)만 쓴다. 로봇 · 사람 · 말풍선 자리를 가린 채로 있으면 건너편으로 옮긴다(순수 계산).

export type Corner = "top-left" | "top-right";
/** 지금 자리는 이만큼(px) 바깥까지 닿아야 가린 것으로 본다. */
const COVER_MARGIN = 8;
/** 옮겨 갈 자리는 이만큼(px) 바깥까지 본다: 바로 옆에 있는 것은 곧 다시 가리게 된다. */
const CLEAR_MARGIN = 24;
/** 가린 채로 이만큼(ms) 지나야 옮긴다: 카메라가 움직이는 동안(640ms) 스쳐 가는 것, 2초쯤 잠깐 나오는 화면에는 옮기지 않는다. */
export const VISION_SETTLE_MS = 2500;
/** 옮긴 뒤 이 시간(ms) 동안은 다시 옮기지 않는다. */
export const VISION_DWELL_MS = 4000;
/** 건너편도 가릴 때는 이 비율보다 덜 가려야 옮긴다: 비슷하게 가리면 옮겨도 곧 다시 옮기게 된다. */
const CLEARLY_LESS = .5;

/** 지금 장면: 카메라가 다른 장면으로 바뀌면 id가 바뀐다. moveMs는 카메라가 새 장면으로 옮겨 가는 시간(ms)이다. */
export interface Shot { id: number; moveMs: number }

/** 가리면 안 되는 것의 화면 자리와 무게(클수록 먼저 비킨다). never: 그쪽으로는 옮겨 가지 않는다(TV 화면). */
export type Subject = Box & { weight: number; never?: boolean };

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

/** home: 왼쪽 위에 있을 때의 자리. 오른쪽 위는 같은 여백으로 좌우를 뒤집은 자리다. */
export function cornerBox(corner: Corner, home: Box, stage: BoxSize): Box {
  return corner === "top-left" ? home : { ...home, x0: stage.width - home.x1, x1: stage.width - home.x0 };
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
  private coveredSince: number | null = null;
  private last = -Infinity;
  private shot: number | undefined;
  /** 카메라가 새 장면에 닿는 때(ms). 그때 가린 것은 VISION_SETTLE_MS를 기다리지 않는다. */
  private cut: number | null = null;

  /**
   * 지금 자리가 아무것도 가리지 않으면 그대로 둔다. 가린 채로 VISION_SETTLE_MS가 지나면, 건너편이 비었거나 훨씬 덜 가릴 때만 옮긴다.
   * 장면이 바뀌면(shot.id) 카메라가 새 장면에 닿자마자 고른다: 사용자 결정(2026-12-09).
   * 아직 옮길 때가 아니면 다시 물어볼 때까지 남은 시간(ms)을 돌려준다.
   */
  place(now: number, home: Box, stage: BoxSize, subjects: readonly Subject[], shot?: Shot): number | null {
    // 시계가 뒤로 가면(다시 보기를 되감음) 왼쪽 위에서 다시 시작하고 앞서 센 기다림은 버린다: 되감은 다시 보기가 처음 열 때와 같게 보인다.
    if (now < this.last) {
      this.corner = "top-left";
      this.movedAt = -Infinity;
      this.coveredSince = null;
      this.cut = null;
    }
    this.last = now;
    if (shot && shot.id !== this.shot) {
      if (this.shot !== undefined) this.cut = now + shot.moveMs;
      this.shot = shot.id;
    }
    const here = covered(cornerBox(this.corner, home, stage), COVER_MARGIN, subjects);
    if (here === 0) {
      this.coveredSince = null;
      if (this.cut !== null && now >= this.cut) this.cut = null;
      return null;
    }
    this.coveredSince ??= now;
    const atCut = this.cut !== null && this.coveredSince <= this.cut;
    const wait = Math.max(atCut ? this.cut! : this.coveredSince + VISION_SETTLE_MS, this.movedAt + VISION_DWELL_MS) - now;
    if (wait > 0) return wait;
    // 새 장면에서는 한 번만 바로 고른다: 그때 옮기지 않으면 그 뒤로는 늘 기다린다.
    this.cut = null;
    const other: Corner = this.corner === "top-left" ? "top-right" : "top-left";
    // TV 화면은 지금 자리보다 더 가리는 쪽으로 옮기지 않는다: 지금 자리가 무엇을 얼마나 가리든.
    const never = subjects.filter(subject => subject.never);
    if (covered(cornerBox(other, home, stage), CLEAR_MARGIN, never) > covered(cornerBox(this.corner, home, stage), CLEAR_MARGIN, never)) return null;
    if (covered(cornerBox(other, home, stage), CLEAR_MARGIN, subjects) < here * CLEARLY_LESS) {
      this.corner = other;
      this.movedAt = now;
      this.coveredSince = null;
    }
    return null;
  }
}

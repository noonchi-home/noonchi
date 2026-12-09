import type { BoxSize } from "./fit";
import type { Box } from "./labels";

type Point = {x: number; y: number};
const intersects = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const contains = (box: Box, p: Point) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1;
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);
const EDGE = 8;
const GAP = 30;
const CONNECTOR_CLEARANCE = 2;
const MAX_LEADER = 96;
export const COMPACT_TWIN_WIDTH = 520;

/** 말풍선은 대상이 트윈 안(가장자리 EDGE 안쪽)에 보일 때만 뜬다. */
const shownAt = (at: Point, box: BoxSize) => contains({x0:EDGE,y0:EDGE,x1:box.width-EDGE,y1:box.height-EDGE}, at);

/**
 * 대상 바로 위에 뜬 말풍선과 이음줄이 차지하는 자리: Vision 화면이 여기를 비켜야 말풍선이 뜬다.
 * 대상이 화면 밖이면 말풍선이 뜨지 않으므로 null이다.
 */
export function tagReach(at: Point, tag: BoxSize, box: BoxSize): Box | null {
  if (!shownAt(at, box)) return null;
  return {x0:at.x-tag.width/2, y0:at.y-tag.height-GAP, x1:at.x+tag.width/2, y1:at.y+EDGE};
}

export function placeChangeTag(at: Point, tag: BoxSize, box: BoxSize, blocked: readonly Box[],
  neighbors: readonly Point[] = [], uncovered: readonly Box[] = []) {
  if (!shownAt(at, box) || blocked.some(b => contains(b, at)) ||
      tag.width > box.width - 2 * EDGE || tag.height > box.height - 2 * EDGE) return null;
  const center = at.x - tag.width / 2;
  let nearest = Infinity;
  let outward = 0;
  for (const point of neighbors) {
    const dx = point.x - at.x;
    const dy = point.y - at.y;
    const distance = Math.hypot(dx,dy);
    if (distance >= nearest || Math.abs(dx) > tag.width * .75 || Math.abs(dy) > tag.height + GAP) continue;
    nearest = distance;
    outward = (dx > 0 || (dx === 0 && dy > 0)) ? -.5 : .5;
  }
  const offsets = [outward, 0, -.38, .38, -.62, .62, -.78, .78].map(offset => offset * tag.width);
  const preferred = [GAP,GAP+tag.height/2,GAP+tag.height+6].flatMap(gap =>
    offsets.map(x => ({x:center+x,y:at.y-tag.height-gap})));
  const compact = box.width <= COMPACT_TWIN_WIDTH;
  if (compact) {
    const edges = [...blocked,...uncovered].flatMap(b => [b.x0-tag.width,b.x1]).sort((a,b) => Math.abs(a-center)-Math.abs(b-center));
    preferred.push(...[GAP,GAP-4,GAP+tag.height+6].flatMap(gap =>
      edges.map(x => ({x,y:at.y-tag.height-gap}))));
  }
  for (const {x, y} of preferred) {
    const x0 = clamp(x, EDGE, box.width - tag.width - EDGE);
    const y0 = clamp(y, EDGE, box.height - tag.height - EDGE);
    const rect = {x0, y0, x1:x0+tag.width, y1:y0+tag.height};
    const gap = at.y - rect.y1;
    const tip = {x:clamp(at.x,x0+8,rect.x1-8),y:rect.y1+CONNECTOR_CLEARANCE};
    const leader = {x0:Math.min(tip.x,at.x)-CONNECTOR_CLEARANCE,y0:Math.min(tip.y,at.y)-CONNECTOR_CLEARANCE,
      x1:Math.max(tip.x,at.x)+CONNECTOR_CLEARANCE,y1:Math.max(tip.y,at.y)+CONNECTOR_CLEARANCE};
    const reach = compact ? Math.max(MAX_LEADER,tag.width*.7) : MAX_LEADER;
    if (gap < GAP - 4 || Math.hypot(at.x-tip.x,at.y-tip.y) > reach ||
        blocked.some(b => intersects(rect,b) || intersects(leader,b)) ||
        uncovered.some(b => intersects(rect,b))) continue;
    return {...rect,tip};
  }
  return null;
}

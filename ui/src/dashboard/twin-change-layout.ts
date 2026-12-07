import type { BoxSize } from "./fit";
import type { Box } from "./labels";

type Point = {x: number; y: number};
type Attachment = "top" | "bottom" | "left" | "right";
const intersects = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const contains = (box: Box, p: Point) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1;
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);
const EDGE = 8;
const GAP = 26;
const TAIL = 7;
const TAIL_HALF = 5;

export function placeChangeTag(at: Point, tag: BoxSize, box: BoxSize, blocked: readonly Box[], aboveOnly = false) {
  if (!contains({x0:EDGE,y0:EDGE,x1:box.width-EDGE,y1:box.height-EDGE}, at) || blocked.some(b => contains(b, at)) ||
      tag.width > box.width - 2 * EDGE || tag.height > box.height - 2 * EDGE) return null;
  const center = at.x - tag.width / 2;
  const offsets = [0, -tag.width * .38, tag.width * .38, -tag.width * .62, tag.width * .62];
  const preferred: {x: number; y: number; side: Attachment}[] = offsets.map(x => ({x:center+x,y:at.y-tag.height-GAP,side:"bottom"}));
  if (!aboveOnly) {
    preferred.push(...offsets.map(x => ({x:center+x,y:at.y+GAP,side:"top" as const})),
      {x:at.x+GAP,y:at.y-tag.height/2,side:"left"}, {x:at.x-tag.width-GAP,y:at.y-tag.height/2,side:"right"});
  }
  for (const {x, y, side} of preferred) {
    const x0 = clamp(x, EDGE, box.width - tag.width - EDGE);
    const y0 = clamp(y, EDGE, box.height - tag.height - EDGE);
    const rect = {x0, y0, x1:x0+tag.width, y1:y0+tag.height};
    const vertical = side === "top" || side === "bottom";
    const sign = side === "bottom" || side === "right" ? 1 : -1;
    const xBase = vertical ? clamp(at.x,x0+12,rect.x1-12) : side === "left" ? x0 : rect.x1;
    const yBase = vertical ? side === "top" ? y0 : rect.y1 : clamp(at.y,y0+10,rect.y1-10);
    const gap = sign * (vertical ? at.y - yBase : at.x - xBase);
    const tip = {x:xBase + (vertical ? 0 : sign*TAIL),y:yBase + (vertical ? sign*TAIL : 0)};
    const leader = {x0:Math.min(xBase,at.x)-TAIL_HALF,y0:Math.min(yBase,at.y)-TAIL_HALF,
      x1:Math.max(xBase,at.x)+TAIL_HALF,y1:Math.max(yBase,at.y)+TAIL_HALF};
    if (gap < GAP - 4 || Math.hypot(at.x-tip.x,at.y-tip.y) > GAP * 1.75 ||
        blocked.some(b => intersects(rect,b) || intersects(leader,b))) continue;
    const baseA = {x:xBase - (vertical ? TAIL_HALF : 0),y:yBase - (vertical ? 0 : TAIL_HALF)};
    const baseB = {x:xBase + (vertical ? TAIL_HALF : 0),y:yBase + (vertical ? 0 : TAIL_HALF)};
    return {...rect,tip,tail:`${baseA.x},${baseA.y} ${tip.x},${tip.y} ${baseB.x},${baseB.y}`};
  }
  return null;
}

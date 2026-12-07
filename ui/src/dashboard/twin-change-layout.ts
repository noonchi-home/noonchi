import type { BoxSize } from "./fit";
import type { Box } from "./labels";

type Point = {x: number; y: number};
const intersects = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const contains = (box: Box, p: Point) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1;
const EDGE = 6;
const GAP = 18;

export function placeChangeTag(at: Point, tag: BoxSize, box: BoxSize, blocked: readonly Box[]) {
  if (!contains({x0:EDGE,y0:EDGE,x1:box.width-EDGE,y1:box.height-EDGE}, at) ||
      blocked.some(b => contains(b, at)) || tag.width > box.width - 2 * EDGE || tag.height > box.height - 2 * EDGE) return null;
  const preferred = [
    [at.x + GAP, at.y - tag.height - GAP],
    [at.x + GAP, at.y + GAP],
    [at.x - tag.width - GAP, at.y - tag.height - GAP],
    [at.x - tag.width - GAP, at.y + GAP],
    [at.x - tag.width / 2, at.y - tag.height - GAP],
    [at.x - tag.width / 2, at.y + GAP],
    [at.x + GAP * 2, at.y - tag.height / 2],
    [at.x - tag.width - GAP * 2, at.y - tag.height / 2],
  ];
  for (const [left = 0, top = 0] of preferred) {
    const x0 = Math.min(Math.max(left, EDGE), box.width - tag.width - EDGE);
    const y0 = Math.min(Math.max(top, EDGE), box.height - tag.height - EDGE);
    const rect = {x0, y0, x1:x0+tag.width, y1:y0+tag.height};
    if (!contains(rect, at) && !blocked.some(b => intersects(rect, b))) return rect;
  }
  return null;
}

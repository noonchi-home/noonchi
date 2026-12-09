// 다시 보기 영상의 특징점(<다시 보기 폴더>/points.json, scripts/replay-points.ts가 만든다): 영상에서 찾아 프레임마다 따라간 모서리 점.
// Vision 화면은 영상 시각의 점을 영상 위에 그린다. 두 프레임 사이에서는 같은 점을 고르게 옮겨, 영상이 움직여도 점이 제자리에 붙어 있다.
// 점 그리기(paintPoints)는 라이브 Vision의 점(LivePoints.tsx)도 같이 쓴다.
import { fitBox, toBox, type BoxSize } from "./fit";

export interface FilmPoints {
  version: 1;
  /** 영상 파일 sha256(16진 64자). */
  film: string;
  /** 프레임 간격(ms). frames[i]는 영상 시각 i × stepMs의 점이다. */
  stepMs: number;
  /** 점을 찾은 그림 크기(px). 점 자리는 이 크기의 픽셀이다. */
  frame: BoxSize;
  /** 프레임마다 [id, x, y, id, x, y, …]. 같은 id는 같은 점이다. */
  frames: number[][];
}

export interface FilmPointsNow {
  /** 점 자리(찾은 그림 px). */
  points: { x: number; y: number }[];
}

/** 받은 값이 이 영상의 특징점 파일이면 그대로, 아니면 null. */
export function parseFilmPoints(value: unknown, film: string): FilmPoints | null {
  const data = value as Partial<FilmPoints> | null;
  return data && data.version === 1 && data.film === film && typeof data.stepMs === "number" && data.stepMs > 0 &&
    !!data.frame && data.frame.width > 0 && data.frame.height > 0 && Array.isArray(data.frames)
    ? data as FilmPoints : null;
}

/** 영상 시각 ms의 점. 따라간 프레임 밖이면 null. 한쪽 프레임에만 있는 점은 가까운 프레임 쪽에서만 보인다. */
export function filmPointsAt(data: FilmPoints | null, ms: number): FilmPointsNow | null {
  if (!data || !Number.isFinite(ms) || ms < 0) return null;
  const index = Math.floor(ms / data.stepMs);
  const from = data.frames[index];
  if (!from) return null;
  const to = data.frames[index + 1] ?? [];
  const share = data.frames[index + 1] ? ms / data.stepMs - index : 0;
  const next = new Map<number, number>();
  for (let i = 0; i < to.length; i += 3) next.set(to[i], i);
  const points: FilmPointsNow["points"] = [];
  for (let i = 0; i < from.length; i += 3) {
    const j = next.get(from[i]);
    if (j === undefined) {
      if (share < .5) points.push({ x: from[i + 1], y: from[i + 2] });
      continue;
    }
    next.delete(from[i]);
    points.push({ x: from[i + 1] + (to[j + 1] - from[i + 1]) * share, y: from[i + 2] + (to[j + 2] - from[i + 2]) * share });
  }
  if (share >= .5) for (const j of next.values()) points.push({ x: to[j + 1], y: to[j + 2] });
  return { points };
}

/** 그리는 데 쓰는 canvas 부분(시험은 대역을 넣는다). */
export interface PointCtx {
  fillStyle: string | CanvasGradient | CanvasPattern;
  clearRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  arc(x: number, y: number, radius: number, start: number, end: number): void;
  fill(): void;
}

/** 점 모양(토큰 viz.point): 점 색, 테 색, 칸 너비에 대한 점 반지름과 테 굵기. */
export interface PointStyle { color: string; casing: string; radiusShare: number; casingShare: number }

/** 점들을 칸(size, CSS px)에 그린다. 영상과 같은 배율 · 자리(가운데 cover)에 맞춘다. 점마다 테를 먼저, 그 위에 점을 그린다. */
export function paintPoints(ctx: PointCtx, now: FilmPointsNow | null, frame: BoxSize, size: BoxSize, style: PointStyle): void {
  ctx.clearRect(0, 0, size.width, size.height);
  if (!now) return;
  const fit = fitBox(frame, size, "cover");
  const radius = size.width * style.radiusShare;
  for (const point of now.points) {
    const { x, y } = toBox(fit, [point.x, point.y]);
    for (const [fill, r] of [[style.casing, radius + size.width * style.casingShare], [style.color, radius]] as const) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

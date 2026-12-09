import { expect, it } from "vitest";
import { filmPointsAt, paintPoints, parseFilmPoints, type PointCtx } from "../../src/dashboard/film-points";

const film = "4".repeat(64);
const data = { version: 1, film, stepMs: 100, frame: { width: 320, height: 180 },
  frames: [[1, 10, 20, 2, 100, 50], [1, 20, 20, 3, 200, 90], []] };

it("takes only this film's points file", () => {
  expect(parseFilmPoints(data, film)).toBe(data);
  expect(parseFilmPoints(data, "5".repeat(64))).toBeNull();
  expect(parseFilmPoints({ ...data, version: 2 }, film)).toBeNull();
  expect(parseFilmPoints(null, film)).toBeNull();
});

it("gives each followed point's place at the film time, moving it evenly between two frames", () => {
  const points = parseFilmPoints(data, film);
  expect(filmPointsAt(points, 0)).toEqual({ points: [{ x: 10, y: 20 }, { x: 100, y: 50 }] });
  // 사이에서는 두 프레임에 다 있는 점만 옮기고, 한쪽에만 있는 점은 가까운 프레임 쪽에서만 보인다
  expect(filmPointsAt(points, 30)).toEqual({ points: [{ x: 13, y: 20 }, { x: 100, y: 50 }] });
  expect(filmPointsAt(points, 50)).toEqual({ points: [{ x: 15, y: 20 }, { x: 200, y: 90 }] });
  expect(filmPointsAt(points, 100)).toEqual({ points: [{ x: 20, y: 20 }, { x: 200, y: 90 }] });
  expect(filmPointsAt(points, 180)).toEqual({ points: [] });
  expect(filmPointsAt(points, 250)).toEqual({ points: [] });
});

it("gives nothing outside the followed frames", () => {
  const points = parseFilmPoints(data, film);
  expect(filmPointsAt(points, 300)).toBeNull();
  expect(filmPointsAt(points, -1)).toBeNull();
  expect(filmPointsAt(points, Number.NaN)).toBeNull();
  expect(filmPointsAt(null, 0)).toBeNull();
});

it("paints each point where the film shows it, cropped the way the Vision film is", () => {
  const drawn: { x: number; y: number; r: number; fill: string }[] = [];
  let x = 0, y = 0, r = 0;
  const ctx: PointCtx = {
    fillStyle: "",
    clearRect: () => { drawn.length = 0; },
    beginPath() {},
    arc(cx, cy, radius) { x = cx; y = cy; r = radius; },
    fill() { drawn.push({ x, y, r, fill: String(ctx.fillStyle) }); },
  };
  // 320×180 그림을 300×300 칸에 꽉 채우면 배율 300 / 180, 왼쪽으로 (533.3 − 300) / 2만큼 잘린다
  const style = { color: "point", casing: "casing", radiusShare: .01, casingShare: .005 };
  paintPoints(ctx, { points: [{ x: 160, y: 90 }, { x: 0, y: 0 }] }, data.frame, { width: 300, height: 300 }, style);
  expect(drawn.map(dot => [Math.round(dot.x), Math.round(dot.y), dot.r, dot.fill])).toEqual([
    [150, 150, 4.5, "casing"], [150, 150, 3, "point"],
    [-117, 0, 4.5, "casing"], [-117, 0, 3, "point"],
  ]);
  paintPoints(ctx, null, data.frame, { width: 300, height: 300 }, style);
  expect(drawn).toEqual([]);
});

import { expect, it } from "vitest";
import { FeatureTracker, corners } from "../src/shared/feature-track.js";

const W = 320, H = 180;

/** A room-like world twice the frame's size: a flat wall with boxes of other greys, whose corners are the features. Same every run. */
const WORLD = (() => {
  const width = W * 2, height = H * 2;
  const pixels = new Uint8Array(width * height).fill(128);
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let box = 0; box < 60; box++) {
    const x0 = Math.floor(random() * (width - 40)), y0 = Math.floor(random() * (height - 40));
    const w = 14 + Math.floor(random() * 50), h = 14 + Math.floor(random() * 40);
    const grey = 30 + Math.floor(random() * 200);
    for (let y = y0; y < Math.min(height, y0 + h); y++) pixels.fill(grey, y * width + x0, y * width + Math.min(width, x0 + w));
  }
  return { width, pixels };
})();

/** What the camera sees after turning so that the picture has moved by (dx, dy) px. */
function frame(dx = 0, dy = 0): Uint8Array {
  const out = new Uint8Array(W * H);
  const x0 = W / 2 - dx, y0 = H / 2 - dy;
  for (let y = 0; y < H; y++) out.set(WORLD.pixels.subarray((y0 + y) * WORLD.width + x0, (y0 + y) * WORLD.width + x0 + W), y * W);
  return out;
}

/** Runs the frames through a new tracker and gives the last two steps. */
function follow(...frames: Uint8Array[]) {
  const tracker = new FeatureTracker(W, H);
  const steps = frames.map(gray => tracker.step(gray));
  return { before: steps[steps.length - 2], after: steps[steps.length - 1] };
}

it("finds the corners of the boxes and nothing on a flat wall", () => {
  const found = corners(frame(), W, H, { perCell: 2 });
  expect(found.length).toBeGreaterThan(30);
  const picture = frame();
  for (const { x, y } of found) {
    const around = [picture[(y - 3) * W + x - 3], picture[(y - 3) * W + x + 3], picture[(y + 3) * W + x - 3], picture[(y + 3) * W + x + 3]];
    expect(new Set(around).size, `(${x}, ${y}) is on a corner`).toBeGreaterThan(1);
  }
  expect(corners(new Uint8Array(W * H).fill(128), W, H, { perCell: 2 })).toEqual([]);
});

it.each([
  { name: "a slow turn", dx: -7, dy: 3 },
  { name: "a fast pan", dx: 34, dy: -5 },
])("keeps each point on its corner through $name", ({ dx, dy }) => {
  const { before, after } = follow(frame(), frame(), frame(), frame(dx, dy));
  const moved = after.points.flatMap(point => {
    const was = before.points.find(old => old.id === point.id);
    return was ? [[point.x - was.x, point.y - was.y]] : [];
  });
  expect(moved.length).toBeGreaterThan(20);
  for (const move of moved) expect(move).toEqual([dx, dy]);
  expect(after.shift).toEqual({ dx, dy });
});

it("keeps every point where it is while the picture stands still", () => {
  const { before, after } = follow(frame(), frame(), frame(), frame());
  expect(after.points).toEqual(before.points);
  expect(after.points.length).toBeGreaterThan(30);
  expect(after.shift).toEqual({ dx: 0, dy: 0 });
});

it("shows only points it has followed, so the first frames show none", () => {
  const tracker = new FeatureTracker(W, H);
  expect(tracker.step(frame())).toEqual({ points: [], shift: null });
  expect(tracker.step(frame()).points).toEqual([]);
  expect(tracker.step(frame()).points.length).toBeGreaterThan(30);
});

it("drops the points that leave the picture and finds new ones for the part that came in", () => {
  const tracker = new FeatureTracker(W, H);
  let step = tracker.step(frame());
  for (let i = 0; i < 3; i++) step = tracker.step(frame());
  const first = step.points;
  // Eight steps of 30 px: three quarters of the first picture has gone out on the right.
  for (let i = 1; i <= 8; i++) step = tracker.step(frame(30 * i, 0));
  for (let i = 0; i < 3; i++) step = tracker.step(frame(240, 0));
  const kept = step.points.filter(point => first.some(old => old.id === point.id));
  for (const point of kept) {
    const old = first.find(o => o.id === point.id)!;
    expect([point.x - old.x, point.y - old.y]).toEqual([240, 0]);
  }
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length).toBeLessThan(first.length / 2);
  expect(step.points.length).toBeGreaterThan(30);
  expect(step.points.filter(point => point.x < 240).length).toBeGreaterThan(20);
  expect(new Set(step.points.map(point => point.id)).size).toBe(step.points.length);
});

it("leaves out the part of the picture it is told to, so a person walking through carries no points", () => {
  const tracker = new FeatureTracker(W, H);
  const person = (x: number, y: number) => x >= 100 && x < 180 && y >= 20;
  let step = tracker.step(frame());
  for (let i = 0; i < 3; i++) step = tracker.step(frame());
  expect(step.points.filter(point => person(point.x, point.y)).length).toBeGreaterThan(3);
  step = tracker.step(frame(), person);
  expect(step.points.filter(point => person(point.x, point.y))).toEqual([]);
  for (let i = 0; i < 3; i++) step = tracker.step(frame(), person);
  expect(step.points.filter(point => person(point.x, point.y))).toEqual([]);
  expect(step.points.length).toBeGreaterThan(20);
});

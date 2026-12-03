// 폰 눈 자리를 걷기 격자에 맞추기(src/layout/walk-snap.ts, 사용자 지시 2026-12-03 「바라보는 방향 말고 이동은 트윈 그리드로 보정」): 한양목련 실제 장면.
// 가구 실제 상자 안 자리는 가장 가까운 걷기 격자 점으로, 가구를 가로지르는 두 자리 사이는 격자 길로. 방향은 받지 않는다.
import { describe, expect, it } from "vitest";
import type { SceneObject, Vec2 } from "../src/contract/layout.js";
import { loadCatalog } from "../src/layout/catalog.js";
import { resolveHome } from "../src/layout/homes.js";
import { roomAt } from "../src/layout/route.js";
import { loadScene } from "../src/layout/scene.js";
import { DEFAULT_TWIN_DIR } from "../src/layout/twin-files.js";
import { walkWay } from "../src/layout/walk-grid.js";
import { walkPath, walkPoints, walkSnap } from "../src/layout/walk-snap.js";

const home = resolveHome(DEFAULT_TWIN_DIR, "mokryeon_180b");
const scene = loadScene(home)!;
const catalog = loadCatalog(home.catalogDir);
const way = walkWay(scene, (type) => catalog.get(type)?.footprint);
const objects = scene.objects as SceneObject[];
const table = objects.find((o) => o.type === "dining_table")!;
const fridge = objects.find((o) => o.type === "fridge")!;
const dishes = objects.find((o) => o.type === "dish_cabinet")!;

/** 가구 실제 상자(장면 자료의 자리 · 크기 · 회전, 여유 없이) 안인가. */
function inside(o: SceneObject, p: Vec2): boolean {
  const dims = o.footprint ?? catalog.get(o.type)!.footprint!;
  const yaw = o.rotation?.[1] ?? ((90 - o.plan.facing_deg) * Math.PI) / 180;
  const dx = p[0] - o.plan.position[0], dy = p[1] - o.plan.position[1];
  const x = dx * Math.cos(yaw) - dy * Math.sin(yaw), y = dx * Math.sin(yaw) + dy * Math.cos(yaw);
  return Math.abs(x) < (dims[0] * (o.scale?.[0] ?? 1)) / 2 && Math.abs(y) < (dims[1] * (o.scale?.[2] ?? 1)) / 2;
}
/** a→b 선을 2cm마다 보아 어느 가구 상자에도 들어가지 않는가. */
function clear(a: Vec2, b: Vec2): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.02));
  for (let k = 0; k <= n; k++) {
    const p: Vec2 = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
    if (objects.some((o) => o.mount === "floor" && o.type !== "dining_chair" && (o.footprint ?? catalog.get(o.type)?.footprint) && inside(o, p))) return false;
  }
  return true;
}
const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const isGridPoint = (p: Vec2) => way.grid.points.some((q) => dist(p, q) < 1e-9);

describe("폰 눈 자리 걷기 격자 맞춤", () => {
  it.each([["식탁", table], ["냉장고", fridge]])("%s 상자 안 자리는 같은 방에서 가장 가까운 걷기 격자 점으로 옮긴다", (_, o) => {
    const p: Vec2 = [o.plan.position[0] + 0.1, o.plan.position[1] - 0.05];
    expect(inside(o, p)).toBe(true);
    const got = walkSnap(way, p);
    expect(inside(o, got)).toBe(false);
    expect(isGridPoint(got)).toBe(true);
    const room = roomAt(way.geometry.floor, p);
    expect(roomAt(way.geometry.floor, got)).toBe(room);
    const nearer = way.grid.points.filter((q) => roomAt(way.geometry.floor, q) === room && dist(q, p) < dist(got, p) - 1e-9);
    expect(nearer).toEqual([]);
  });

  it("벽 너머 다른 방 격자 점이 더 가까워도 같은 방(거실) 격자 점으로 옮긴다: 그릇장", () => {
    const p: Vec2 = [11.59, 3.87];
    expect([inside(dishes, p), roomAt(way.geometry.floor, p)]).toEqual([true, "living"]);
    const nearest = way.grid.points.reduce((a, q) => (dist(q, p) < dist(a, p) ? q : a));
    expect(roomAt(way.geometry.floor, nearest)).not.toBe("living");
    const got = walkSnap(way, p);
    expect([roomAt(way.geometry.floor, got), inside(dishes, got), isGridPoint(got)]).toEqual(["living", false, true]);
  });

  it("가구 밖 자리는 그대로 둔다(걷기 여유 안이어도)", () => {
    const edge: Vec2 = [table.plan.position[0] + 0.5, table.plan.position[1]];
    expect(inside(table, edge)).toBe(false);
    for (const p of [[10.77, 2.61] as Vec2, edge]) expect(walkSnap(way, p)).toEqual(p);
  });

  it("식탁을 가로지르는 두 자리 사이는 격자 길로 돌아가고, 끝은 다음 자리다", () => {
    const [x, y] = table.plan.position;
    const from: Vec2 = [x, y - 0.9], to: Vec2 = [x, y + 0.9];
    expect(clear(from, to)).toBe(false);
    const path = walkPath(way, from, to);
    expect(path.length).toBeGreaterThan(1);
    expect(path.at(-1)).toEqual(to);
    const line = [from, ...path];
    for (let i = 1; i < line.length; i++) expect(clear(line[i - 1]!, line[i]!)).toBe(true);
  });

  it("가로지르지 않는 두 자리는 다음 자리 하나, 다음 자리가 가구 안이면 맞춘 자리로 끝난다", () => {
    expect(walkPath(way, [10.77, 2.61], [10.6, 2.9])).toEqual([[10.6, 2.9]]);
    const into: Vec2 = [table.plan.position[0] + 0.1, table.plan.position[1] - 0.05];
    const path = walkPath(way, [10.77, 2.61], into);
    expect(isGridPoint(path.at(-1)!)).toBe(true);
    expect(inside(table, path.at(-1)!)).toBe(false);
  });
});

describe("기록 점 읽을 때 맞춤", () => {
  const [x, y] = table.plan.position;
  const pt = (ms: number, position: Vec2, yaw: number) => ({ ms, position, yaw_deg: yaw, pitch_deg: -10, height_m: 1.2 });

  it("식탁 안 점은 맞춘 자리로, 식탁을 가로지르는 두 점 사이에는 두 시각 사이 ms로 격자 길 점이 들어가고 방향은 기록 값 그대로다", () => {
    const raw = [pt(0, [x, y - 0.9], 100), pt(1000, [x + 0.05, y + 0.1], 110), pt(2000, [x, y + 0.9], 130)];
    const got = walkPoints(way, raw);
    expect(got[0]).toEqual(raw[0]);
    expect(got.at(-1)).toEqual(raw[2]);
    const at1000 = got.find((p) => p.ms === 1000)!;
    expect(inside(table, at1000.position)).toBe(false);
    expect(isGridPoint(at1000.position)).toBe(true);
    expect(at1000.yaw_deg).toBe(110);
    for (let i = 1; i < got.length; i++) {
      expect(got[i]!.ms).toBeGreaterThan(got[i - 1]!.ms);
      expect(clear(got[i - 1]!.position, got[i]!.position)).toBe(true);
    }
    expect(got.length).toBeGreaterThan(3);
    expect(got.filter((p) => p.ms % 1000 !== 0).every((p) => p.yaw_deg === (p.ms < 1000 ? 110 : 130))).toBe(true);
    expect(raw[1]!.position).toEqual([x + 0.05, y + 0.1]);
  });

  it("가구 밖에서 가로지르지 않는 점은 그대로다", () => {
    const raw = [pt(0, [10.77, 2.61], 117), pt(250, [10.6, 2.9], 118)];
    expect(walkPoints(way, raw)).toEqual(raw);
  });
});

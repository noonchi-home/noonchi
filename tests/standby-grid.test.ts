// 대기 자리는 걷기 격자 점 하나다(사용자 12-03 「기존 대기 위치도 좌표 그리드에서 하나로 찍어서 표현하면 되겠네」).
// 녹화 모드 도착은 영상 시각 걷기(placements.json walks)에서 나온 폰 격자 점이 그 대기 자리 격자 점과 같아지는 때다.
// 값은 09(시나리오3(전체).MOV, placements.json take-09): 시작 자리 [10.84, 2.54] 117도, 걷기 식탁 48.5~55.5초 · 싱크대 62.5~72.6초 · 거실 대기 자리 79.2~94.2초.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CameraTrackWalk } from "../src/contract/camera-track.js";
import type { SceneObject } from "../src/contract/layout.js";
import { loadCatalog } from "../src/layout/catalog.js";
import { resolveHome } from "../src/layout/homes.js";
import { loadScene } from "../src/layout/scene.js";
import { cloidWayOf, timedGridEye } from "../src/layout/timed-walk.js";
import { DEFAULT_TWIN_DIR } from "../src/layout/twin-files.js";
import { gridPoint, walkWay } from "../src/layout/walk-grid.js";
import { recordedGridEye } from "../src/server/home/recorded-walk.js";

const home = resolveHome(DEFAULT_TWIN_DIR, "mokryeon_180b");
const scene = loadScene(home)!;
const catalog = loadCatalog(home.catalogDir);
const footprint = (type: string) => catalog.get(type)?.footprint;
const objects = scene.objects as SceneObject[];
const idOf = (type: string) => objects.find((o) => o.type === type)?.id ?? null;
const byId = new Map(objects.map((o) => [o.id, o] as const));

const START_09 = { position: [10.84, 2.54] as [number, number], yaw_deg: 117 };
const WALKS_09: CameraTrackWalk[] = [
  { fromMs: 48_500, toMs: 55_500, to: "table" }, { fromMs: 62_500, toMs: 72_600, to: "sink" }, { fromMs: 79_200, toMs: 94_200, to: "standby", room: "living" },
];
const RAW = scene.stations.stations.find((s) => s.id === "living_standby")!.position;

describe("대기 자리 격자 점", () => {
  const way = walkWay(scene, footprint);
  const lattice = way.grid.points.slice(0, way.grid.lattice);

  it("stations.json 거실 대기 자리(원래 값 [6.98, 6.38])는 읽을 때 가장 가까운 걷기 격자 점이 된다", () => {
    const standby = way.standby.get("living")!;
    expect(standby).toEqual(gridPoint(way.grid, RAW));
    expect(lattice.some((q) => q[0] === standby[0] && q[1] === standby[1])).toBe(true);
    expect(standby).not.toEqual(RAW);
  });

  it("09 걷기 길의 폰 격자 점은 대기 자리로 걷는 끝(94초 무렵)에 대기 자리 격자 점과 같아지고, 그 전에는 다르다", () => {
    const cloid = cloidWayOf(way, scene.stations, { table: idOf("dining_table"), sink: idOf("sink_counter") },
      (id) => byId.get(id)?.room ?? null, (id) => { const p = byId.get(id)?.plan?.position; return p ? [p[0], p[1]] : null; });
    const standby = way.standby.get("living")!;
    const same = (ms: number) => { const g = timedGridEye(way.grid, START_09, WALKS_09, cloid, ms); return g[0] === standby[0] && g[1] === standby[1]; };
    let first: number | null = null;
    for (let ms = 0; ms <= 100_000 && first === null; ms += 100) if (same(ms)) first = ms;
    expect(first).not.toBeNull();
    expect(first!).toBeGreaterThanOrEqual(93_000);
    expect(first!).toBeLessThanOrEqual(94_200);
    expect(same(116_000)).toBe(true);
  });

  it("서버: 재생 중인 녹화 원본(sha256:…)의 촬영 칸 walks와 시작 자리로 폰 격자 점을 낸다. 영상 시각 걷기(track video)가 아니면 null", () => {
    const dir = mkdtempSync(join(tmpdir(), "standby-grid-"));
    const sha = "a".repeat(64);
    writeFileSync(join(dir, "sources.json"), JSON.stringify([{ source: "시나리오3(전체).MOV", ref: sha }]));
    const placements = (track: string) => JSON.stringify({ takes: { "take-09": { title: "09", source: "시나리오3(전체).MOV", position: START_09.position, yawDeg: 117, track, walks: WALKS_09 } } });
    writeFileSync(join(dir, "placements.json"), placements("video"));
    let offsetMs = 94_200;
    const core = {
      phone: { recordingNow: () => ({ ref: "sha256:" + sha, offsetMs }) },
      startStore: { get: () => ({ position: START_09.position, yawDeg: 117, label: "", facingLabel: "" }) },
      scene,
    } as unknown as Parameters<typeof recordedGridEye>[0];
    const walk = { way: () => way };
    expect(recordedGridEye(core, walk, dir)).toEqual(way.standby.get("living"));
    offsetMs = 80_000;
    expect(recordedGridEye(core, walk, dir)).not.toEqual(way.standby.get("living"));
    writeFileSync(join(dir, "placements.json"), placements("yaw"));
    expect(recordedGridEye(core, walk, dir)).toBeNull();
  });
});

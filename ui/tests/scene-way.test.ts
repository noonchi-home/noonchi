// 장면만으로 만든 걷기 길(setup/calibrate-walk.ts sceneWay): 실제 한양목련 장면에서 식탁 · 싱크대 앞자리는 계획 선과 같은 moveStop(그 물건의 방),
// 볼 곳은 stations.json 앞자리 look_at(없으면 물건 자리), 대기 자리는 걷기 격자의 방 대기 자리. 물건에 room이 없으면 평면 방 다각형에서 찾는다.
import { describe, expect, it } from "vitest";
import type { XZ } from "../../src/contract/plan.ts";
import { floorPlanFrom, roomAt } from "../../src/layout/route.ts";
import { moveStop, walkWay } from "../../src/layout/walk-grid.ts";
import { sceneWay } from "../src/setup/calibrate-walk";
import { SCENE } from "./dashboard/cup-run";

type Thing = { id: string; type?: string; room?: string; plan: { position: XZ } };
const things = SCENE.objects as unknown as Thing[];
const table = things.find((o) => o.type === "dining_table")!;
const sink = things.find((o) => o.type === "sink_counter")!;
const NEAR: XZ = [10.77, 2.59];
const fronts = (SCENE as { stations?: { surface_fronts?: { surface_id: string; look_at?: XZ }[] } }).stations?.surface_fronts ?? [];
const lookOf = (o: Thing) => fronts.find((f) => f.surface_id === o.id)?.look_at ?? o.plan.position;

describe("장면 걷기 길(sceneWay)", () => {
  it("식탁 · 싱크대 앞자리는 그 물건 방의 moveStop, 볼 곳은 앞자리 look_at(없으면 물건 자리)", () => {
    const grid = walkWay(SCENE);
    const way = sceneWay(SCENE);
    for (const [target, o] of [["table", table], ["sink", sink]] as const) {
      const stop = moveStop(grid, o.id, o.room ?? null, NEAR)!;
      expect(way.place(target, NEAR)).toEqual({ stop: [stop[0], stop[1]], look: [lookOf(o)[0], lookOf(o)[1]] });
    }
  });

  it("방 대기 자리는 걷기 격자의 대기 자리, 모르는 방이면 null", () => {
    const grid = walkWay(SCENE);
    const [room, p] = [...grid.standby][0]!;
    expect(sceneWay(SCENE).standby!(room)).toEqual([p[0], p[1]]);
    expect(sceneWay(SCENE).standby!("없는 방")).toBeNull();
  });

  it("물건에 room이 없으면 평면 방 다각형에서 찾은 방으로 앞자리를 정한다(앞자리 없는 식탁 → 그 방 대기 자리)", () => {
    const stations = (SCENE as { stations: { surface_fronts?: { surface_id: string }[] } }).stations;
    const bare = { ...SCENE, stations: { ...stations, surface_fronts: (stations.surface_fronts ?? []).filter((f) => f.surface_id !== table.id) },
      objects: things.map((o) => (o.id === table.id ? { ...o, room: undefined } : o)) } as typeof SCENE;
    const room = roomAt(floorPlanFrom(SCENE), table.plan.position)!;
    const standby = walkWay(bare).standby.get(room);
    expect(standby).toBeDefined();
    // 방을 모르면 near에 가장 가까운 격자 점이 되므로, 대기 자리에서 먼 near로 묻는다
    const far: XZ = [standby![0] + 6, standby![1] + 6];
    expect(moveStop(walkWay(bare), table.id, null, far)).not.toEqual(standby);
    expect(sceneWay(bare).place("table", far)?.stop).toEqual([standby![0], standby![1]]);
  });

  it("물건에 room이 있으면 평면 다각형보다 그 room을 쓴다(앞자리 없는 식탁 → 적힌 방 대기 자리)", () => {
    const stations = (SCENE as { stations: { surface_fronts?: { surface_id: string }[] } }).stations;
    const home = roomAt(floorPlanFrom(SCENE), table.plan.position)!;
    const grid = walkWay(SCENE);
    const [other, p] = [...grid.standby].find(([r]) => r !== home)!;
    const moved = { ...SCENE, stations: { ...stations, surface_fronts: (stations.surface_fronts ?? []).filter((f) => f.surface_id !== table.id) },
      objects: things.map((o) => (o.id === table.id ? { ...o, room: other } : o)) } as typeof SCENE;
    expect(sceneWay(moved).place("table", NEAR)?.stop).toEqual([p[0], p[1]]);
  });
});

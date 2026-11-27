// TV 시청 종료(시나리오 2 학습): TV가 켜진 동안 시청 구역에 앉아 보던 사람이 떠나 자리가 비면 그 빈 자리 시작 시각에 watch_end 하나.
// 그 줄의 자리: 시청 구역 이름, TV 방, 자취로 하나로 정해진 다음 방(Agent Trace 「시청 종료 · 소파 → 자리 떠남」 · 「사용자 이동 · 거실 → 침실」).
import { describe, expect, it } from "vitest";
import { TvHabitWatch, watchEndPlace } from "../src/goal/tv-habit.js";
import type { TvHabitEvent } from "../src/contract/tv-habit.js";
import type { StationMap } from "../src/contract/stations.js";
import type { WorldView } from "../src/contract/world.js";

const ev = (o: Partial<{ empty: boolean; watch: boolean; seen: boolean; since: number | null; photo: number }>) =>
  ({ empty: false, watch: false, photo: 1, seen: true, since: null, ...o });

describe("TV 시청 종료", () => {
  it("TV가 켜진 동안 앉아 보던 사람이 떠나 자리가 비면 그 빈 자리 시작 시각에 한 번", () => {
    const out: TvHabitEvent[] = [];
    const w = new TvHabitWatch("h", (e) => out.push(e));
    w.tick("tv", "on", ev({ watch: true }), 1000);
    w.tick("tv", "on", ev({ empty: true, since: 4000 }), 6500);
    w.tick("tv", "on", ev({ empty: true, since: 4000 }), 6750);
    expect(out).toEqual([{ home: "h", device: "tv", kind: "watch_end", atMs: 4000, originId: "watch_end:tv:4000" }]);
  });
  it("보던 사람이 없었거나 TV가 꺼져 있으면 내지 않는다", () => {
    const out: TvHabitEvent[] = [];
    const w = new TvHabitWatch("h", (e) => out.push(e));
    w.tick("tv", "on", ev({ empty: true, since: 4000 }), 6500);
    w.tick("tv", "off", ev({ watch: true }), 7000);
    w.tick("tv", "off", ev({ empty: true, since: 8000 }), 9000);
    expect(out).toEqual([]);
  });
  it("빈 자리 시작을 모르거나 시청 구역이 안 보이면 기다린다", () => {
    const out: TvHabitEvent[] = [];
    const w = new TvHabitWatch("h", (e) => out.push(e));
    w.tick("tv", "on", ev({ watch: true }), 1000);
    w.tick("tv", "on", ev({ empty: true, since: null }), 3000);
    w.tick("tv", "on", ev({ empty: true, since: 2500, seen: false }), 3500);
    expect(out).toEqual([]);
    w.tick("tv", "on", ev({ empty: true, since: 2500 }), 4000);
    expect(out.map((e) => e.atMs)).toEqual([2500]);
  });
});

describe("시청 종료 자리", () => {
  const map = {
    stations: [{ id: "living_standby", name: "거실 대기 자리", room: "living", roles: ["standby", "observe"], position: [0, 0], look_at: [1, 1], surfaces: ["tv_1", "sofa_1"], rooms: ["living"], observes_zone_ids: ["sofa_watch"] }],
    zones: [{ id: "sofa_watch", name: "소파", room: "living", polygon: [[0, 0], [1, 0], [1, 1]] }, { id: "dining_seat", name: "식탁", room: "kitchen", polygon: [[0, 0], [1, 0], [1, 1]] }],
  } as unknown as StationMap;
  const view = (trail: { room: string | null; at_ms: number }[]) => ({ person_trail: trail.map((t) => ({ position: [0, 0], ...t })) }) as unknown as WorldView;
  it("시청 구역 이름과 TV 방, 빈 자리 시작 뒤 자취의 방이 하나면 그 방", () => {
    expect(watchEndPlace(map, "tv_1", view([{ room: "living", at_ms: 3000 }, { room: "bed1", at_ms: 5000 }]), 4000)).toEqual({ zone: "소파", room: "living", to: "bed1" });
  });
  it("자취의 방이 둘이거나 TV 방뿐이면 다음 방은 없다", () => {
    expect(watchEndPlace(map, "tv_1", view([{ room: "bed1", at_ms: 5000 }, { room: "bath", at_ms: 6000 }]), 4000).to).toBeNull();
    expect(watchEndPlace(map, "tv_1", view([{ room: "living", at_ms: 5000 }]), 4000).to).toBeNull();
    expect(watchEndPlace(map, "tv_1", view([{ room: "bed1", at_ms: 3000 }]), 4000).to).toBeNull();
  });
  it("이 TV를 보는 관찰 자리가 없으면 구역·방이 없다", () => {
    expect(watchEndPlace(map, "tv_2", view([]), 4000)).toEqual({ zone: null, room: null, to: null });
    expect(watchEndPlace(null, "tv_1", view([]), 4000)).toEqual({ zone: null, room: null, to: null });
  });
});

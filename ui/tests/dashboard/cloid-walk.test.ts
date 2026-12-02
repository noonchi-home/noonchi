// 녹화 재생 트윈의 클로이드 자세: 로봇 상태 변경의 이동 단계(식탁·싱크대로 가기)를 영상 시각으로 옮기고,
// 시작 자리에서 격자 길을 따라 0.8 m/s로 가구 앞자리까지 걸은 뒤 그 앞자리의 볼 곳을 본다.
import { describe, expect, it } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { STEP_LABEL } from "../../../src/act/labels";
import { CLOID, cloidAt, cloidMoves, type CloidWay } from "../../src/dashboard/cloid-walk";
import { cloidSpots, trackSpots } from "../../src/dashboard/RecordedHome";
import { FAN } from "../../src/twin";

type XZ = [number, number];
function change(id: number, issued: number, label?: string): StoredNodeDelivery {
  return {
    id, event: "node_delivery", session: "one", seq: id, from: "act", to: "recorder", topic: "/robot/changes", message: "로봇 상태 변경",
    issued_ms: issued, received_ms: issued + 40, robot_state: label ? "run" : "idle", step: label ? { plan_id: "p", number: id, label } : null,
  };
}
const scene = (id: number, issued: number): StoredNodeDelivery => ({
  id, event: "node_delivery", session: "one", seq: id, from: "perception", to: "world", topic: "/perception/scene", message: "사진 관찰 결과",
  issued_ms: issued, received_ms: issued + 10,
});

describe("cloidMoves", () => {
  it("식탁·싱크대로 가기 단계를 영상 시각의 이동으로 바꾸고, 다음 로봇 상태 변경에서 끝낸다", () => {
    const events = [
      change(1, 10_000, STEP_LABEL.goTable), scene(2, 11_000), change(3, 13_000, STEP_LABEL.pickCup),
      change(4, 14_000, STEP_LABEL.goSink),
    ];
    expect(cloidMoves(events, 9_000)).toEqual([
      { atMs: 1_000, endMs: 4_000, target: "table" },
      { atMs: 5_000, endMs: null, target: "sink" },
    ]);
  });

  it("같은 변경이 두 번 와도 이동은 하나다", () => {
    const go = change(1, 10_000, STEP_LABEL.goTable);
    expect(cloidMoves([go, { ...go, id: 2 }, change(3, 12_000)], 10_000)).toEqual([{ atMs: 0, endMs: 2_000, target: "table" }]);
  });
});

describe("cloidAt", () => {
  // 앞자리: 식탁 [4,0](볼 곳 [4,-1]), 싱크대 [4,3](볼 곳 [5,3]). 길은 x 먼저, 그다음 y로 꺾는다
  const way: CloidWay = {
    place: (target) => (target === "table" ? { stop: [4, 0], look: [4, -1] } : { stop: [4, 3], look: [5, 3] }),
    route: (from, to) => [from, [to[0], from[1]], to],
  };
  const start = { position: [0, 0] as XZ, yaw_deg: 90 };
  const walkMs = (m: number) => (m / CLOID.walk_mps) * 1000;

  it("이동 전에는 시작 자리에서 시작 방향을 본다", () => {
    expect(cloidAt(start, [{ atMs: 1_000, endMs: null, target: "table" }], way, 999)).toEqual({
      eye: { position: [0, 0], yaw_deg: 90, height_m: CLOID.height_m, pitch_deg: CLOID.pitch_deg },
      route: null, leg: null,
    });
  });

  it("걷는 중에는 길 위 0.8 m/s 자리에서 가는 쪽을 보고, 남은 길을 낸다", () => {
    const at = cloidAt(start, [{ atMs: 1_000, endMs: null, target: "table" }], way, 1_000 + walkMs(2));
    expect(at.eye.position[0]).toBeCloseTo(2);
    expect(at.eye.position[1]).toBeCloseTo(0);
    expect(at.eye.yaw_deg).toBeCloseTo(0);
    expect(at.route).toEqual([at.eye.position, [4, 0]]);
    // 트윈이 맞출 이 이동 길 전체(처음 ~ 앞자리): 걷는 동안 바뀌지 않는다
    expect(at.leg).toEqual([[0, 0], [4, 0]]);
    expect(cloidAt(start, [{ atMs: 1_000, endMs: null, target: "table" }], way, 1_000 + walkMs(3)).leg).toEqual([[0, 0], [4, 0]]);
  });

  it("앞자리에 닿으면 그 앞자리의 볼 곳을 보고 길은 없다", () => {
    expect(cloidAt(start, [{ atMs: 1_000, endMs: null, target: "table" }], way, 1_000 + walkMs(4) + 1)).toEqual({
      eye: { position: [4, 0], yaw_deg: 270, height_m: CLOID.height_m, pitch_deg: CLOID.pitch_deg },
      route: null, leg: null,
    });
  });

  it("두 번째 이동은 첫 이동이 닿은 자리에서 꺾인 길을 따라 걷는다", () => {
    const moves = [{ atMs: 1_000, endMs: 7_000, target: "table" as const }, { atMs: 7_000, endMs: null, target: "sink" as const }];
    const at = cloidAt(start, moves, way, 7_000 + walkMs(1));
    expect(at.eye.position[0]).toBeCloseTo(4);
    expect(at.eye.position[1]).toBeCloseTo(1);
    expect(at.eye.yaw_deg).toBeCloseTo(90);
    expect(at.route).toEqual([at.eye.position, [4, 3]]);
    expect(at.leg).toEqual([[4, 0], [4, 3]]);
  });

  it("다 걷기 전에 다음 상태가 오면 그 시각에 앞자리로 옮긴다", () => {
    const at = cloidAt(start, [{ atMs: 1_000, endMs: 1_500, target: "sink" }], way, 1_600);
    expect(at).toEqual({ eye: { position: [4, 3], yaw_deg: 0, height_m: CLOID.height_m, pitch_deg: CLOID.pitch_deg }, route: null, leg: null });
  });

  it("앞자리를 모르는 대상이면 움직이지 않고, 격자 길이 없으면 곧은 선으로 걷는다", () => {
    const blind: CloidWay = { place: () => null, route: () => null };
    expect(cloidAt(start, [{ atMs: 0, endMs: null, target: "table" }], blind, 5_000).eye.position).toEqual([0, 0]);
    const straight: CloidWay = { place: way.place, route: () => null };
    const at = cloidAt(start, [{ atMs: 0, endMs: null, target: "sink" }], straight, walkMs(2.5));
    expect(at.eye.position[0]).toBeCloseTo(2);
    expect(at.eye.position[1]).toBeCloseTo(1.5);
    expect(at.route).toEqual([at.eye.position, [4, 3]]);
  });
});

describe("cloidSpots", () => {
  // 트윈이 맞출 클로이드 자리: 서 있으면 눈과 시야각 부채꼴 호의 양 끝·가운데(2 m 앞), 걷는 중이면 이동 길 처음과 끝
  const eye = { position: [1, 2] as XZ, yaw_deg: 0, height_m: CLOID.height_m, pitch_deg: CLOID.pitch_deg };
  it("클로이드가 없으면 맞출 자리도 없다", () => {
    expect(cloidSpots(null)).toEqual([]);
  });
  it("서 있으면 눈 자리와 보는 방향 시야각 부채꼴 호의 양 끝·가운데를 맞춘다", () => {
    const spots = cloidSpots({ eye, route: null, leg: null });
    const half = (FAN.spreadDeg * Math.PI) / 360;
    const want: XZ[] = [[1, 2], [1 + 2 * Math.cos(half), 2 - 2 * Math.sin(half)], [3, 2], [1 + 2 * Math.cos(half), 2 + 2 * Math.sin(half)]];
    expect(spots.map((s) => ("height" in s.spot ? s.spot.height : null))).toEqual(want.map(() => CLOID.height_m));
    const got = spots.map((s) => ("position" in s.spot ? s.spot.position : [NaN, NaN]));
    expect(got).toHaveLength(4);
    got.forEach((p, i) => { expect(p[0]).toBeCloseTo(want[i]![0], 9); expect(p[1]).toBeCloseTo(want[i]![1], 9); });
  });
  it("걷는 중이면 지금 자리가 아니라 이동 길의 처음과 끝을 맞춘다", () => {
    const spots = cloidSpots({ eye: { ...eye, position: [2, 0] }, route: [[2, 0], [4, 0]], leg: [[0, 0], [2, 0], [4, 0]] });
    expect(spots.map((s) => "position" in s.spot && s.spot.position)).toEqual([[0, 0], [4, 0]]);
  });
});

describe("trackSpots", () => {
  // 폰 보정 기록(카메라 길)이 있으면 트윈은 길 전체 범위를 맞춘다: 폰을 돌리거나 걸어도 보기가 매 프레임 흔들리지 않는다
  const point = (ms: number, position: XZ, yaw_deg: number) => ({ ms, position, yaw_deg, pitch_deg: -10, height_m: 1.2 });
  const track = { version: 1 as const, sha: "a".repeat(64), home: "h", points: [point(0, [1, 5], 0), point(500, [3, 2], 90), point(900, [2, 4], 180)] };
  it("길 전체의 가장 작은 x·y와 가장 큰 x·y 두 자리를 눈 높이로 맞춘다", () => {
    expect(trackSpots(track).map((s) => s.spot)).toEqual([
      { position: [1, 2], height: CLOID.height_m },
      { position: [3, 5], height: CLOID.height_m },
    ]);
  });
  it("점이 없는 길이면 맞출 자리가 없다", () => {
    expect(trackSpots({ ...track, points: [] })).toEqual([]);
  });
});

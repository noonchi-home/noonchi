// 녹화 재생 트윈의 클로이드가 영상별 카메라 길(<sha>.track.json)을 따라간다: 점 사이 자리는 선형, 방향은 짧은 쪽으로 돈다.
// 길이 있으면 자동 걷기보다 먼저 쓰고, 이동 단계 동안 남은 길 선은 지금 자세 → 앞자리 격자 길이다. 길이 없으면 자동 걷기 그대로.
import { describe, expect, it } from "vitest";
import type { CameraTrack } from "../../../src/contract/camera-track";
import { CLOID, type CloidWay } from "../../src/dashboard/cloid-walk";
import { cloidNow, filmAt, trackPose } from "../../src/dashboard/cloid-track";

type XZ = [number, number];
const SHA = "ef".repeat(32);
const track = (points: CameraTrack["points"]): CameraTrack => ({ version: 1, sha: SHA, home: "mokryeon_180b", points });
const TWO = track([
  { ms: 1000, position: [0, 0], yaw_deg: 350, pitch_deg: -10, height_m: 1.2 },
  { ms: 2000, position: [2, 4], yaw_deg: 10, pitch_deg: -20, height_m: 1.4 },
]);

describe("trackPose", () => {
  it("두 점 사이는 자리·숙임·높이를 선형으로, 방향은 350° → 10°를 0°를 지나 짧은 쪽으로 돈다", () => {
    const mid = trackPose(TWO, 1500)!;
    expect(mid.position[0]).toBeCloseTo(1);
    expect(mid.position[1]).toBeCloseTo(2);
    expect(mid.yaw_deg).toBeCloseTo(0);
    expect(mid.pitch_deg).toBeCloseTo(-15);
    expect(mid.height_m).toBeCloseTo(1.3);
    expect(trackPose(TWO, 1250)!.yaw_deg).toBeCloseTo(355);
    expect(trackPose(TWO, 1750)!.yaw_deg).toBeCloseTo(5);
  });

  it("10° → 350°도 짧은 쪽(0°를 지나)으로 돈다", () => {
    const back = track([
      { ms: 0, position: [0, 0], yaw_deg: 10, pitch_deg: 0, height_m: 1 },
      { ms: 100, position: [0, 0], yaw_deg: 350, pitch_deg: 0, height_m: 1 },
    ]);
    expect(trackPose(back, 25)!.yaw_deg).toBeCloseTo(5);
    expect(trackPose(back, 75)!.yaw_deg).toBeCloseTo(355);
  });

  it("첫 점 앞은 첫 점, 마지막 점 뒤는 마지막 점이고, 점이 없으면 null", () => {
    expect(trackPose(TWO, 0)).toEqual({ position: [0, 0], yaw_deg: 350, pitch_deg: -10, height_m: 1.2 });
    expect(trackPose(TWO, 9000)).toEqual({ position: [2, 4], yaw_deg: 10, pitch_deg: -20, height_m: 1.4 });
    expect(trackPose(track([]), 0)).toBeNull();
  });
});

describe("cloidNow: 카메라 길이 자동 걷기보다 먼저", () => {
  // 앞자리: 식탁 [4,0](볼 곳 [4,-1]). 길은 x 먼저, 그다음 y로 꺾는다
  const way: CloidWay = {
    place: (target) => (target === "table" ? { stop: [4, 0], look: [4, -1] } : null),
    route: (from, to) => [from, [to[0], from[1]], to],
  };
  const start = { position: [9, 9] as XZ, yaw_deg: 90 };
  const goTable = [{ atMs: 1000, endMs: 3000, target: "table" as const }];

  it("길이 있으면 클로이드 자세는 길에서 보간하고 시작 자리·자동 걷기는 쓰지 않는다", () => {
    const at = cloidNow({ start, moves: goTable, way, track: TWO, ms: 1500 })!;
    expect(at.eye.position[0]).toBeCloseTo(1);
    expect(at.eye.position[1]).toBeCloseTo(2);
    expect(at.eye.yaw_deg).toBeCloseTo(0);
    expect(at.eye.height_m).toBeCloseTo(1.3);
  });

  it("이동 단계 동안 남은 길 선은 지금 길 자세 → 앞자리 격자 길이고, 단계가 끝나면 없다", () => {
    const at = cloidNow({ start, moves: goTable, way, track: TWO, ms: 1500 })!;
    expect(at.route).toEqual([at.eye.position, [4, at.eye.position[1]], [4, 0]]);
    expect(cloidNow({ start, moves: goTable, way, track: TWO, ms: 999 })!.route).toBeNull();
    expect(cloidNow({ start, moves: goTable, way, track: TWO, ms: 3000 })!.route).toBeNull();
  });

  it("이동 길 전체(leg)는 단계 시작 때 길 자세(1초: [0,0]) → 앞자리 격자 길이고 걷는 동안 바뀌지 않는다. 단계 밖이면 없다", () => {
    for (const ms of [1000, 1500, 2999]) expect(cloidNow({ start, moves: goTable, way, track: TWO, ms })!.leg).toEqual([[0, 0], [4, 0]]);
    expect(cloidNow({ start, moves: goTable, way, track: TWO, ms: 999 })!.leg).toBeNull();
    expect(cloidNow({ start, moves: goTable, way, track: TWO, ms: 3000 })!.leg).toBeNull();
    expect(cloidNow({ start: null, moves: [], way: null, track: TWO, ms: 1500 })!.leg).toBeNull();
  });

  it("길이 있으면 시작 자리를 몰라도 길을 따른다. 길 안 시각이면 움직이는 중이다", () => {
    const at = cloidNow({ start: null, moves: [], way: null, track: TWO, ms: 2000 })!;
    expect(at.eye).toEqual({ position: [2, 4], yaw_deg: 10, pitch_deg: -20, height_m: 1.4 });
    expect(at.moving).toBe(true);
    expect(cloidNow({ start: null, moves: [], way: null, track: TWO, ms: 2001 })!.moving).toBe(false);
  });

  it("길이 없거나 점이 없으면 지금처럼 시작 자리에서 자동으로 걷는다", () => {
    const walkMs = (m: number) => (m / CLOID.walk_mps) * 1000;
    // 시작 [9,9] → 식탁 앞자리 [4,0]: x 먼저 5m 걷고 y로 꺾는다. 1m 걸은 자리
    for (const t of [null, track([])]) {
      const at = cloidNow({ start: { position: [9, 0], yaw_deg: 90 }, moves: [{ atMs: 0, endMs: null, target: "table" }], way, track: t, ms: walkMs(1) })!;
      expect(at.eye.position[0]).toBeCloseTo(8);
      expect(at.eye.position[1]).toBeCloseTo(0);
      expect(at.eye.height_m).toBe(CLOID.height_m);
      expect(at.moving).toBe(true);
      expect(at.leg).toEqual([[9, 0], [4, 0]]);
    }
    expect(cloidNow({ start: null, moves: [], way, track: null, ms: 0 })).toBeNull();
    expect(cloidNow({ start, moves: [], way: null, track: null, ms: 0 })).toBeNull();
  });
});

describe("cloidNow: 영상별 재생 설정(placements.json track)", () => {
  // 앞자리: 식탁 [4,0], 거실 대기 자리 [0,9]. 길은 x 먼저, 그다음 y로 꺾는다
  const way: CloidWay = {
    place: (target) => (target === "table" ? { stop: [4, 0], look: [4, -1] } : null),
    route: (from, to) => [from, [to[0], from[1]], to],
    standby: (room) => (room === "living" ? [0, 9] : null),
  };
  const begin = { position: [9, 0] as XZ, yaw_deg: 90 };
  /** 자리 · 방향이 TWO와 전혀 다른 기록. */
  const OTHER = track([
    { ms: 0, position: [50, 50], yaw_deg: 200, pitch_deg: 5, height_m: 2 },
    { ms: 9000, position: [60, 60], yaw_deg: 290, pitch_deg: 5, height_m: 2 },
  ]);

  it("yaw(08): 자리는 명령대로 걷기 길, 방향만 기록 값(숙임 · 높이는 걷기 값)", () => {
    const moves = [{ atMs: 0, endMs: null, target: "table" as const }];
    const ms = (1 / CLOID.walk_mps) * 1000; // 1m 걸은 때 = 1250ms
    for (const t of [TWO, OTHER]) {
      const at = cloidNow({ start: begin, moves, way, track: t, ms, replay: { use: "yaw", walks: [] } })!;
      expect(at.eye.position[0]).toBeCloseTo(8);
      expect(at.eye.position[1]).toBeCloseTo(0);
      expect(at.eye.yaw_deg).toBeCloseTo(trackPose(t, ms)!.yaw_deg);
      expect([at.eye.pitch_deg, at.eye.height_m]).toEqual([CLOID.pitch_deg, CLOID.height_m]);
      expect(at.leg).toEqual([[9, 0], [4, 0]]);
      expect(at.moving).toBe(true);
      // 트윈 맞춤 자세는 걷기 방향(-x = 180°): 폰 방향이 흔들려도 보기가 흔들리지 않는다
      expect(at.walkEye!.yaw_deg).toBeCloseTo(180);
    }
    expect(trackPose(TWO, ms)!.yaw_deg).toBeCloseTo(355);
  });

  it("video: 자리는 영상 시각 걷기 길(걷는 때만 고르게 움직여 끝 시각에 닿고 그 밖에는 서 있음), 기록 자리와 무관, 방향은 기록 값", () => {
    const replay = { use: "video" as const, walks: [
      { fromMs: 1000, toMs: 3000, to: "table" as const },
      { fromMs: 5000, toMs: 6300, to: "standby" as const, room: "living" },
    ] };
    const at = (t: CameraTrack | null, ms: number) => cloidNow({ start: begin, moves: [], way, track: t, ms, replay })!;
    for (const t of [TWO, OTHER, null]) {
      for (const ms of [0, 1000]) expect(at(t, ms).eye.position).toEqual([9, 0]);
      // 식탁 앞 [4,0]까지 5m를 2초에: 2초 시각은 가운데
      expect(at(t, 2000).eye.position[0]).toBeCloseTo(6.5);
      expect(at(t, 2000).leg).toEqual([[9, 0], [4, 0]]);
      for (const ms of [3000, 4000, 4999]) expect(at(t, ms).eye.position).toEqual([4, 0]);
      // 거실 대기 자리 [0,9]까지 13m(x 4m → y 9m)를 1.3초에: 0.5초면 5m → [0, 1]
      expect(at(t, 5500).eye.position[0]).toBeCloseTo(0);
      expect(at(t, 5500).eye.position[1]).toBeCloseTo(1);
      for (const ms of [6300, 9000]) expect(at(t, ms).eye.position).toEqual([0, 9]);
    }
    expect(at(TWO, 1500).eye.yaw_deg).toBeCloseTo(0);
    expect(at(OTHER, 4000).eye.yaw_deg).toBeCloseTo(trackPose(OTHER, 4000)!.yaw_deg);
    // 기록이 없으면 방향도 걷기 길, 걷는 때 밖이면 움직이지 않는다
    expect(at(null, 2000).eye.yaw_deg).toBeCloseTo(180);
    expect([at(null, 2000).moving, at(null, 4000).moving]).toEqual([true, false]);
  });

  it("폰이 처음 자리에 서 있기만 한 영상(08 타이머 뒤 복귀: 사람이 돌아와 폰은 가지 않았다)은 로봇이 제자리에 있고 이동 명령은 가려던 길로만 그린다", () => {
    // 폰은 [9,0] 둘레 20cm 안에 있었다. 로봇은 6초에 식탁 앞 [4,0]으로 가라는 명령을 받고, 사람이 돌아와 앉아 14초에 취소된다.
    const still = track([
      { ms: 0, position: [9, 0], yaw_deg: 120, pitch_deg: -25, height_m: 1.4 },
      { ms: 5000, position: [9.1, .1], yaw_deg: 124, pitch_deg: -25, height_m: 1.4 },
      { ms: 19000, position: [8.95, 0], yaw_deg: 122, pitch_deg: -25, height_m: 1.4 },
    ]);
    const moves = [{ atMs: 6000, endMs: 14000, target: "table" as const }];
    const at = (ms: number) => cloidNow({ start: begin, moves, way, track: still, ms, replay: { use: "yaw", walks: [] } })!;
    for (const ms of [2500, 6000, 8500, 13999, 14000, 18000]) {
      expect(at(ms).eye.position).toEqual([9, 0]);
      expect(at(ms).eye.yaw_deg).toBeCloseTo(trackPose(still, ms)!.yaw_deg);
      expect(at(ms).moving).toBe(false);
    }
    // 명령을 받은 때부터 취소될 때까지 처음 자리 → 식탁 앞 길 전체를 그린다
    for (const ms of [6000, 8500, 13999]) {
      expect(at(ms).route).toEqual([[9, 0], [4, 0]]);
      expect(at(ms).leg).toEqual([[9, 0], [4, 0]]);
      expect(at(ms).planned).toBe(true);
    }
    for (const ms of [5999, 14000, 18000]) {
      expect(at(ms).route).toBeNull();
      expect(at(ms).planned).toBeFalsy();
    }
    // 영상 설정에 가려던 길(plans)이 있으면 격자 길 대신 그 길(09 컵 치우기 길처럼 옆으로 간 뒤 식탁 쪽으로)
    const replay = { use: "yaw" as const, walks: [], plans: { table: [[9, 3], [4, 3], [4, 0]] as XZ[] } };
    const planned = cloidNow({ start: begin, moves, way, track: still, ms: 8500, replay })!;
    expect(planned.route).toEqual([[9, 0], [9, 3], [4, 3], [4, 0]]);
    expect(planned.eye.position).toEqual([9, 0]);
  });

  it("방향 기록이 없는 20초 칸(보정 화면 칸)은 걷기 방향, 기록이 있는 칸은 기록 방향", () => {
    // TWO는 0~20초 칸에만 점이 있다(1·2초). 20~40초 칸에서 식탁으로 걷는다
    const replay = { use: "video" as const, walks: [{ fromMs: 21000, toMs: 23000, to: "table" as const }] };
    const at = (ms: number) => cloidNow({ start: begin, moves: [], way, track: TWO, ms, replay })!;
    expect(at(1500).eye.yaw_deg).toBeCloseTo(0);
    expect(at(19999).eye.yaw_deg).toBeCloseTo(10);
    expect(at(20000).eye.yaw_deg).toBeCloseTo(90);
    expect(at(22000).eye.yaw_deg).toBeCloseTo(180);
    const yaw = cloidNow({ start: begin, moves: [{ atMs: 20000, endMs: null, target: "table" }], way, track: TWO, ms: 21000, replay: { use: "yaw", walks: [] } })!;
    expect(yaw.eye.yaw_deg).toBeCloseTo(180);
  });
});

describe("filmAt: 길을 찾는 영상과 시각", () => {
  const url = `/api/manual-learning/video/${SHA}.mp4`;
  it("영상 주소의 sha와 영상 시각(ms): 내보내기면 내보내기 시각, 아니면 재생 자리 초", () => {
    expect(filmAt({ exportTime: 1750, point: { playback: { url, seconds: 1.5 } } })).toEqual({ sha: SHA, ms: 1750 });
    expect(filmAt({ point: { playback: { url, seconds: 1.5 } } })).toEqual({ sha: SHA, ms: 1500 });
    expect(filmAt({ point: { playback: { url: "/x.mp4", seconds: 1 } } })).toEqual({ sha: null, ms: 1000 });
    expect(filmAt({ point: {} })).toEqual({ sha: null, ms: null });
  });
});

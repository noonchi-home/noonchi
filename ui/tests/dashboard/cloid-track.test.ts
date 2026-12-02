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

describe("filmAt: 길을 찾는 영상과 시각", () => {
  const url = `/api/manual-learning/video/${SHA}.mp4`;
  it("영상 주소의 sha와 영상 시각(ms): 내보내기면 내보내기 시각, 아니면 재생 자리 초", () => {
    expect(filmAt({ exportTime: 1750, point: { playback: { url, seconds: 1.5 } } })).toEqual({ sha: SHA, ms: 1750 });
    expect(filmAt({ point: { playback: { url, seconds: 1.5 } } })).toEqual({ sha: SHA, ms: 1500 });
    expect(filmAt({ point: { playback: { url: "/x.mp4", seconds: 1 } } })).toEqual({ sha: null, ms: 1000 });
    expect(filmAt({ point: {} })).toEqual({ sha: null, ms: null });
  });
});

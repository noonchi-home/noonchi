// 폰 보정 화면의 걷기 길 자리(calibrate-walk.ts): 걷기 길 영상(placements.json track video)이면 영상 시각의 클로이드 자리는
// 렌더 · 녹화 재생과 같은 영상 시각 걷기 자리다(시작 자리 → walks의 fromMs~toMs 동안 앞자리까지 고르게). 다른 설정이면 자리를 바꾸지 않는다.
import { describe, expect, it } from "vitest";
import type { CameraTrackReplay } from "../../src/contract/camera-track.ts";
import type { CloidWay } from "../../src/layout/timed-walk.ts";
import { onWalk, walkPlace } from "../src/setup/calibrate-walk";

const START = { position: [10, 2] as [number, number], yaw_deg: 118 };
// 곧은 길: 식탁 앞자리 (14, 2), 거실 대기 자리 (6, 2)
const WAY: CloidWay = {
  place: (target) => (target === "table" ? { stop: [14, 2], look: [14, 0] } : null),
  route: () => null,
  standby: (room) => (room === "living" ? [6, 2] : null),
};
const VIDEO: CameraTrackReplay = { use: "video", walks: [{ fromMs: 30000, toMs: 35000, to: "table" }, { fromMs: 50000, toMs: 60000, to: "standby", room: "living" }] };

describe("보정 화면 걷기 길 자리", () => {
  it("걷기 길 영상: 걷기 전에는 시작 자리, 걷는 동안 고르게, 닿은 뒤에는 앞자리 · 대기 자리", () => {
    expect(walkPlace(VIDEO, START, WAY, 0)).toEqual([10, 2]);
    expect(walkPlace(VIDEO, START, WAY, 29999)).toEqual([10, 2]);
    expect(walkPlace(VIDEO, START, WAY, 32500)).toEqual([12, 2]);
    expect(walkPlace(VIDEO, START, WAY, 40000)).toEqual([14, 2]);
    expect(walkPlace(VIDEO, START, WAY, 55000)).toEqual([10, 2]);
    expect(walkPlace(VIDEO, START, WAY, 70000)).toEqual([6, 2]);
  });

  it("명령 시각 걷기(yaw) · 기록 자리(pose) 영상이거나 시작 자리 · 걷기 길을 모르면 자리를 바꾸지 않는다(null)", () => {
    expect(walkPlace({ use: "yaw", walks: [] }, START, WAY, 40000)).toBeNull();
    expect(walkPlace({ use: "pose", walks: [] }, START, WAY, 40000)).toBeNull();
    expect(walkPlace(undefined, START, WAY, 40000)).toBeNull();
    expect(walkPlace(VIDEO, null, WAY, 40000)).toBeNull();
    expect(walkPlace(VIDEO, START, null, 40000)).toBeNull();
  });

  it("칸 시작 자리: 걷기 길 자리가 있으면 자리만 그 자리로, 방향 · 시각은 그대로", () => {
    const seg = { ms: 39750, position: [10.3, 3.2] as [number, number], yaw_deg: 121 };
    expect(onWalk(seg, [14, 2])).toEqual({ ms: 39750, position: [14, 2], yaw_deg: 121 });
    expect(onWalk(seg, null)).toEqual(seg);
    expect(onWalk(null, [14, 2])).toBeNull();
  });
});

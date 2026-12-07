import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track";
import { cloidNow } from "../../src/dashboard/cloid-track";
import { nativePoseAt, type ArchivedNativeCalibration } from "../../src/dashboard/native-pose";
import { TAKE09_FILM } from "../../src/twin/3d/resident-replay";

const replay: CameraTrackReplay = {
  use: "video", start: [1.13, 2.27], startYaw: 85, yawLead: [[0, 20], [2000, 60]],
  walks: [{ fromMs: 0, toMs: 2000, to: "table", path: [[2.13, 2.27], [2.13, 5.27]] }],
};
const track: CameraTrack = {
  version: 1, sha: "c".repeat(64), home: "test",
  points: [
    { ms: 1010, position: [32, 45], yaw_deg: 350, pitch_deg: -8, height_m: 1.4 },
    { ms: 1070, position: [33, 44], yaw_deg: 10, pitch_deg: -12, height_m: 1.6 },
  ],
};

describe("보정에 저장한 영상 경로", () => {
  it("걷기 격자 없이 저장한 꺾은선의 거리로 보간하고, 폰 방향에만 보정 시차를 적용한다", () => {
    const at = cloidNow({ start: null, moves: [], way: null, replay, track, ms: 1000 });
    expect(at?.eye.position[0]).toBeCloseTo(2.13, 12);
    expect(at?.eye.position[1]).toBeCloseTo(3.27, 12);
    expect(at?.eye.yaw_deg).toBeCloseTo(0);
    expect(at?.route).toEqual([at?.eye.position, [2.13, 5.27]]);
  });

  it("원본에 저장된 선과 폰 샘플 시각을 구분해 반환하고 되감아도 같은 값이다", () => {
    const calibration = { replay, track };
    const middle = nativePoseAt(calibration, 1000);
    expect(middle).toMatchObject({
      status: "interpolated", positionTimesMs: [0, 2000], positionSource: "placements.json#walks[0].path",
      phoneMs: 1040, phoneTimesMs: [1010, 1070], directionSource: track.sha + ".track.json",
      pose: { yaw_deg: 0, pitch_deg: -10, height_m: 1.5 }, leg: [replay.start, ...replay.walks[0]!.path!],
    });
    expect(nativePoseAt(calibration, 2000)).toMatchObject({
      status: "registered", position: [2.13, 5.27], positionTimesMs: [2000], route: null,
      directionStatus: "last-known", phoneTimesMs: [1070], yawDeg: 10,
    });
    expect(nativePoseAt(calibration, 1000)).toEqual(middle);
  });

  it("기준점이 끊긴 이동은 마지막 등록점에 두고, 다음 저장 도착점에서 다시 시작한다", () => {
    const input: CameraTrackReplay = { ...replay, walks: [
      { fromMs: 0, toMs: 500, to: "table" },
      { fromMs: 600, toMs: 1000, to: "sink", path: [[6.21, 1.73]] },
    ] };
    for (const ms of [150, 550, 900]) {
      expect(nativePoseAt({ replay: input, track }, ms)).toMatchObject({
        position: input.start, status: "last-known", positionTimesMs: [0], leg: null, route: null,
      });
    }
    expect(nativePoseAt({ replay: input, track }, 1000)).toMatchObject({
      position: [6.21, 1.73], status: "registered", positionTimesMs: [1000],
    });
  });

  it("좌표 근거가 없으면 폰 XY나 목적지로 자리를 만들지 않는다", () => {
    const input: CameraTrackReplay = { use: "video", walks: replay.walks };
    const result = nativePoseAt({ replay: input, track }, 1050);
    expect(result).toMatchObject({ status: "unknown", position: null, pose: null, route: null, phoneTimesMs: [1010, 1070] });
    expect(nativePoseAt(null, 800)).toMatchObject({ status: "unknown", position: null, yawDeg: null });
    expect(nativePoseAt({ replay, track: null }, 0)).toMatchObject({
      position: replay.start, yawDeg: 85, directionSource: "placements.json#yawDeg", phoneTimesMs: [], pose: null,
    });
  });

  it("빈 폰 보정 구간에서는 마지막 관측 방향을 유지한다", () => {
    const input = { ...track, points: [track.points[0]!, { ...track.points[1]!, ms: 61000 }] };
    expect(nativePoseAt({ replay, track: input }, 30000)).toMatchObject({
      phoneTimesMs: [1010], yawDeg: 350, directionStatus: "last-known",
    });
  });
});

const archive = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../manual-session-media-1129");

it("pivots at registered departure points and corners before each drive, while keeping the filmed gaze", () => {
  const placement: CameraTrackReplay = {use:"video",start:[10.8,2.7],startYaw:117,walks:[
    {fromMs:48500,toMs:55500,to:"table",path:[[9.3,2.7],[9.3,4.5]]},
    {fromMs:62500,toMs:72600,to:"sink",path:[[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,0.9]]},
    {fromMs:79200,toMs:94200,to:"standby",path:[[6.6,0.9],[6.6,2.7],[9.3,2.7],[9.3,7.2],[7.8,7.2]]},
  ]};
  const at = (ms: number) => nativePoseAt({replay:placement,track:null,filmSha:TAKE09_FILM},ms);
  expect(at(48500)).toMatchObject({position:[10.8,2.7],chassis:{yawDeg:117,motion:"turn"}});
  expect(at(48750).position).toEqual([10.8,2.7]);
  expect(at(48750).chassis?.yawDeg).toBeGreaterThan(117);
  expect(at(49800).chassis).toEqual({yawDeg:180,motion:"drive"});
  expect(at(49800).position![0]).toBeLessThan(10.8);
  expect(at(49800).pose?.yaw_deg).toBe(at(49800).yawDeg);
  expect(at(49800).pose?.yaw_deg).not.toBe(at(49800).chassis?.yawDeg);
  for (const {fromMs,toMs,path} of placement.walks) {
    let sample = at(fromMs);
    const corners = new Set<string>();
    for (let ms = fromMs + 25; ms < toMs; ms += 25) {
      const next = at(ms);
      const before = sample.chassis, after = next.chassis;
      if (before?.motion === "turn" && after?.motion === "turn") {
        expect(next.position).toEqual(sample.position);
        if (before.yawDeg !== after.yawDeg) corners.add(String(next.position));
      }
      if (before?.motion === "drive" && after?.motion === "drive") {
        expect(after.yawDeg).toBe(before.yawDeg);
        expect(next.position).not.toEqual(sample.position);
      }
      sample = next;
    }
    for (const corner of path!.slice(0,-1)) expect(corners.has(String(corner))).toBe(true);
    expect(at(toMs)).toMatchObject({status:"registered",position:path!.at(-1),route:null});
    expect(Math.hypot(sample.position![0]-path!.at(-1)![0], sample.position![1]-path!.at(-1)![1])).toBeLessThan(.05);
  }
  expect(at(55500).pose?.yaw_deg).toBeCloseTo(345, 0);
  expect(at(72600).pose?.pitch_deg).toBeCloseTo(-52, 0);
  const firstTurn = at(48750);
  at(94200);
  expect(at(48750)).toEqual(firstTurn);
});
const job = resolve(archive, "resident-run-U1203u/takes/09-7/job.json");

const archivePacket = process.env.NOONCHI_09_CAMERA_TRACK;
it.skipIf(!archivePacket && !existsSync(job))("09-7 keeps its registered path and uses direction from the source replay", () => {
  const packet: ArchivedNativeCalibration = archivePacket ? JSON.parse(readFileSync(archivePacket, "utf8")) : (() => {
    const { sha } = JSON.parse(readFileSync(job, "utf8"));
    const videos = resolve(archive, "videos");
    const track: CameraTrack = JSON.parse(readFileSync(resolve(videos, sha + ".track.json"), "utf8"));
    const placement: ArchivedNativeCalibration["placement"] =
      JSON.parse(readFileSync(resolve(videos, "placements.json"), "utf8")).takes["take-09"];
    return { ok: true, track, placement, replay: {
      use: placement.track, walks: placement.walks, yawLead: placement.yawLead,
      start: placement.position, startYaw: placement.yawDeg,
    } };
  })();
  expect(packet.track.home).toBe("mokryeon_180b");
  expect(packet.track.points).toHaveLength(424);
  const points = [
    [0, 10.8, 2.7], [48500, 10.8, 2.7], [55500, 9.3, 4.5],
    [62500, 9.3, 4.5], [72600, 6.6, 0.9],
    [79200, 6.6, 0.9], [94200, 7.8, 7.2], [116383, 7.8, 7.2],
  ];
  for (const [ms, x, z] of points) {
    const sample = nativePoseAt(packet, ms);
    expect(sample.position?.[0]).toBeCloseTo(x!, 12);
    expect(sample.position?.[1]).toBeCloseTo(z!, 12);
  }
  const arrival = nativePoseAt(packet, 55500);
  expect(arrival).toMatchObject({ directionKind: "source-video", phoneMs: null, phoneTimesMs: [] });
  expect(arrival.yawDeg).toBeCloseTo(345, 0);
  expect(arrival.pose?.pitch_deg).toBeCloseTo(-47, 0);

  const legacy = nativePoseAt({ ...packet, filmSha: "f".repeat(64) }, 55500);
  expect(legacy).toMatchObject({ directionKind: "phone", phoneMs: 57400, phoneTimesMs: [57179, 57433] });
  expect(legacy.yawDeg).toBeCloseTo(138.23897638, 7);
});

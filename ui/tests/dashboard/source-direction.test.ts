import { expect, it } from "vitest";
import type { CameraTrack, CameraTrackReplay } from "../../../src/contract/camera-track";
import { nativePoseAt } from "../../src/dashboard/native-pose";

const filmSha = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
const replay: CameraTrackReplay = {
  use: "video", start: [10.8, 2.7], startYaw: 117, yawLead: [[10000, 1900]],
  walks: [],
};
const track: CameraTrack = {
  version: 1, sha: filmSha, home: "mokryeon_180b",
  points: [{ ms: 0, position: [10.8, 2.7], yaw_deg: 117, pitch_deg: -20, height_m: 1.54 }],
};
const angularDelta = (a: number, b: number) => ((b - a + 540) % 360) - 180;

it("uses the original film clock for the source direction, overriding the reenacted phone angles", () => {
  const calibration = { filmSha, replay, track };
  const poseAt = (ms: number) => nativePoseAt(calibration, ms);
  const yawAt = (ms: number) => poseAt(ms).pose!.yaw_deg;
  const first = poseAt(37000);
  expect(first).toMatchObject({
    directionKind: "source-video", phoneMs: null, phoneTimesMs: [],
    pose: { position: replay.start },
  });
  for (const [from, to, max] of [[37000, 48000, 7], [55500, 59000, 10]]) {
    for (let ms = from; ms <= to; ms += 100) {
      expect(Math.abs(angularDelta(yawAt(from), yawAt(ms)))).toBeLessThan(max);
    }
  }
  expect(angularDelta(yawAt(99000), yawAt(104000))).toBeLessThan(-40);
  expect(angularDelta(yawAt(99000), yawAt(104000))).toBeGreaterThan(-55);
  expect(angularDelta(yawAt(106000), yawAt(110000))).toBeGreaterThan(50);
  expect(poseAt(37000)).toEqual(first);
});

it("uses the hash-bound source without a phone track and uses the phone when the film has no source calibration", () => {
  expect(nativePoseAt({ filmSha, replay, track: null }, 37000)).toMatchObject({
    directionKind: "source-video", pose: { position: replay.start },
  });
  expect(nativePoseAt({ filmSha: "f".repeat(64), replay, track }, 37000)).toMatchObject({
    directionKind: "phone", phoneMs: 38900, phoneTimesMs: [0],
    pose: { yaw_deg: 117, pitch_deg: -20, height_m: 1.54 },
  });
  expect(nativePoseAt({ filmSha, replay, track }, 120000)).toMatchObject({
    directionKind: "phone", phoneMs: 121900,
  });
});

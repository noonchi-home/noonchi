import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { CameraTrack } from "../../../src/contract/camera-track";
import { nativePoseAt } from "../../src/dashboard/native-pose";
import { mountedRecordedEye, recordedGaze, recordedPovEye } from "../../src/dashboard/pov-gaze";
import { fanRim } from "../../src/twin/3d/eye";
import { placeEyeCamera } from "../../src/twin/3d/view";

function recording(angles: [number, number, number][]) {
  const track: CameraTrack = { version: 1, sha: "a".repeat(64), home: "fixture",
    points: angles.map(([ms, yaw_deg, pitch_deg], i) => ({
      ms, yaw_deg, pitch_deg, position: [40,50], height_m: 1+i/10,
    })),
  };
  const calibration = { replay: { use: "video" as const, start: [3,8] as [number,number], walks: [] }, track };
  const turns = recordedGaze(track);
  return (ms: number) => {
    const raw = nativePoseAt(calibration, ms);
    return {raw:raw.pose!, shown:recordedPovEye(raw, turns)!};
  };
}

describe("로봇 표시용 시선", () => {
  it("천천히 0°를 지나는 회전은 원본과 같고, 빠른 한 바퀴도 같은 방향으로 끝까지 돈다", () => {
    const slow = recording([[0,350,-10],[250,10,0]]);
    expect(slow(125).shown).toEqual(slow(125).raw);
    const fast = recording([[0,350,0],[250,80,0],[500,170,0],[750,260,0],[1000,350,0],[3000,350,0]]);
    const yaw = [0,500,1500,2500,3000].map(t=>fast(t).shown.yaw_deg);
    expect(yaw).toEqual([350,50,170,290,350]);
    expect(fast(500).raw.yaw_deg).toBe(170);
    expect(fast(500).shown.position).toEqual(fast(500).raw.position);
    expect(fast(500).shown.height_m).toBe(fast(500).raw.height_m);
  });

  it("빠른 기울기와 복귀도 제한하고, 비어 있는 보정 구간 후에는 다시 관측한 방향에서 시작한다", () => {
    const at = recording([[0,100,0],[100,100,-80],[200,100,0],[300,100,0],[61000,280,-5]]);
    expect(at(100).shown.pitch_deg).toBe(-9);
    expect(at(200).shown.pitch_deg).toBe(0);
    expect(at(30000).shown.yaw_deg).toBe(100);
    expect(at(61000).shown).toEqual(at(61000).raw);
  });

  it("도면 방향과 Three 카메라의 수평 방위·수직 기울기가 알려진 네 방위에서 일치한다", () => {
    const camera = new PerspectiveCamera();
    for (const yaw_deg of [0,90,180,270]) {
      const eye = {position:[3,7] as [number,number], height_m:1.6, yaw_deg, pitch_deg:-35};
      placeEyeCamera(camera, eye);
      const world = camera.getWorldDirection(new Vector3());
      const rim = fanRim(eye.position,yaw_deg,0);
      const [dx,dz] = [rim[0]-3,rim[1]-7];
      const length = Math.hypot(dx,dz);
      expect(world.x/Math.hypot(world.x,world.z)).toBeCloseTo(dx/length,12);
      expect(world.z/Math.hypot(world.x,world.z)).toBeCloseTo(dz/length,12);
      expect(Math.asin(world.y)*180/Math.PI).toBeCloseTo(-35,12);
      expect(camera.position.toArray()).toEqual([3,1.6,7]);
    }
  });

  it("keeps a nearby surface on the sightline when the view moves down to the robot's camera", () => {
    const lens = mountedRecordedEye({
      position:[0, 0], height_m:1.55, yaw_deg:0, pitch_deg:-45,
    }, [[.68, .87, 0]]);
    expect(lens.height_m).toBeCloseTo(.95, 2);
    expect(lens.position[0]).toBeCloseTo(.105, 3);
    expect(lens.yaw_deg).toBe(0);
    const reach = .68 - lens.position[0];
    expect(lens.height_m + reach * Math.tan(lens.pitch_deg * Math.PI / 180)).toBeCloseTo(.87, 2);
  });
});

// @vitest-environment node
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CloidView, recordedCloidMotion } from "../../src/twin/3d/cloid";

describe("CLOiD in the twin", () => {
  it("places the visible asset on the tracked floor and samples arm motion on seek", async () => {
    const scene = new THREE.Scene();
    const model = new THREE.Group();
    const arm = new THREE.Object3D();
    arm.name = "Arm";
    model.add(arm);
    const lens = new THREE.Object3D();
    lens.name = "Primary chest camera glass";
    lens.position.set(0, .95, .14);
    model.add(lens);
    const clip = (name: string, angle: number) => new THREE.AnimationClip(name, 2, [
      new THREE.NumberKeyframeTrack("Arm.rotation[x]", [0, 1, 2], [0, angle, 0]),
    ]);
    const asset = { scene: model, animations: [clip("CloidIdle", .1), clip("CloidDrive", .3), clip("CloidAct", 1)] };
    const view = new CloidView(scene, async () => asset, () => {}, .8);
    view.draw({ at: [2, 4], yaw: 0 }, false, { clip: "CloidAct", seconds: 1 }, 0);
    await Promise.resolve();
    view.draw({ at: [2, 4], yaw: 0 }, false, { clip: "CloidAct", seconds: 1 }, 16);
    const root = model.parent!;
    expect(root.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([2, 0, 4]);
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(root.quaternion).x).toBeCloseTo(1);
    expect(root.scale.toArray()).toEqual([.8, 1, .8]);
    const origin = view.cameraOrigin();
    expect(origin?.x).toBeCloseTo(2 + .8 * .14);
    expect(origin?.y).toBeCloseTo(.95);
    expect(origin?.z).toBeCloseTo(4);
    expect(arm.rotation.x).toBeCloseTo(1);
    view.draw({ at: [2, 4], yaw: 0 }, false, { clip: "CloidAct", seconds: .5 }, 32);
    expect(arm.rotation.x).toBeCloseTo(.5);
    view.draw(null, false, null, 48);
    expect(root.visible).toBe(false);
    view.dispose();
    expect(root.parent).toBeNull();
  });

  it("uses the pose and current robot step at the selected replay time", () => {
    const history = [
      { topic: "/robot/changes", issued_ms: 14_000, robot_state: "run", step: { label: "컵 집기" } },
      { topic: "/robot/changes", issued_ms: 19_000, robot_state: "idle", step: null },
    ] as const;
    expect(recordedCloidMotion(history, 10_000, 3_000, true)).toEqual({ clip: "CloidDrive", seconds: 3 });
    expect(recordedCloidMotion(history, 10_000, 5_250, false)).toEqual({ clip: "CloidAct", seconds: 1.25 });
    expect(recordedCloidMotion(history, 10_000, 5_250, true)).toEqual({ clip: "CloidAct", seconds: 1.25 });
    expect(recordedCloidMotion(history, 10_000, 10_000, false)).toEqual({ clip: "CloidIdle", seconds: 10 });
  });
});

// @vitest-environment node
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, it, onTestFinished } from "vitest";
import { CloidView, recordedCloidMotion } from "../../src/twin/3d/cloid";

describe("CLOiD in the twin", () => {
  it("places the visible asset on the tracked floor and samples arm motion on seek", async () => {
    const scene = new THREE.Scene();
    const model = new THREE.Group();
    const arm = new THREE.Object3D();
    arm.name = "Arm";
    model.add(arm);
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
    expect(arm.rotation.x).toBeCloseTo(1);
    view.draw({ at: [2, 4], yaw: 0 }, false, { clip: "CloidAct", seconds: .5 }, 32);
    expect(arm.rotation.x).toBeCloseTo(.5);
    view.draw(null, false, null, 48);
    expect(root.visible).toBe(false);
    view.dispose();
    expect(root.parent).toBeNull();
  });

  it("uses the animated eye geometry as the origin in each clip", async () => {
    const bytes = await readFile(new URL("../../public/models/cloid.glb", import.meta.url));
    const asset = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, "");
    const scene = new THREE.Scene();
    const view = new CloidView(scene, async () => asset, () => {}, .8);
    onTestFinished(() => view.dispose());
    view.draw({at:[2,4],yaw:0},false,null,0);
    await Promise.resolve();
    const eyeMeshes = ["Open_oval_eye","Open_oval_eye001"].map(name => {
      const mesh = asset.scene.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`Missing model eye ${name}`);
      return mesh;
    });
    for (const clip of ["CloidIdle","CloidDrive","CloidAct"] as const) {
      for (const seconds of [0,.4,.8,1.6]) {
        const gazeYaw = 45 + 30 * seconds;
        view.draw({at:[2 + seconds,4],yaw:45,gazeYaw},clip === "CloidDrive",{clip,seconds},seconds*1000);
        scene.updateMatrixWorld(true);
        const forward = new THREE.Vector3(0,0,1).applyQuaternion(asset.scene.parent!.quaternion);
        expect(forward.x).toBeCloseTo(Math.SQRT1_2);
        expect(forward.z).toBeCloseTo(Math.SQRT1_2);
        const midpoint = new THREE.Vector3();
        for (const mesh of eyeMeshes) midpoint.add(new THREE.Box3().setFromObject(mesh,true).getCenter(new THREE.Vector3()));
        midpoint.divideScalar(eyeMeshes.length);
        expect(view.cameraOrigin()?.distanceTo(midpoint),`${clip} at ${seconds} s`).toBeLessThan(.005);
        if (seconds > 0) {
          view.draw({at:[2 + seconds,4],yaw:45},clip === "CloidDrive",{clip,seconds},seconds*1000);
          expect(view.cameraOrigin()?.distanceTo(midpoint)).toBeGreaterThan(.015);
        }
      }
    }
    view.draw({at:[2,4],yaw:45},false,{clip:"CloidAct",seconds:0},0);
    const lowered = view.cupGrip();
    view.draw({at:[2,4],yaw:45},false,{clip:"CloidAct",seconds:1},1000);
    const raised = view.cupGrip();
    expect(raised?.[1]).toBeGreaterThan((lowered?.[1] ?? Infinity)+.30);
    const fingers = asset.scene.getObjectByName("Tip2R")?.getWorldPosition(new THREE.Vector3());
    expect(fingers?.distanceTo(new THREE.Vector3(...raised ?? [Infinity,Infinity,Infinity]))).toBeLessThan(.12);
    view.draw(null,false,null,2000);
    expect(view.cameraOrigin()).toBeUndefined();
    expect(view.cupGrip()).toBeNull();
  });

  it("uses the pose and current robot step at the selected replay time", () => {
    const history = [
      { topic: "/robot/changes", issued_ms: 14_000, robot_state: "run", step: { label: "컵 집기" } },
      { topic: "/robot/changes", issued_ms: 19_000, robot_state: "idle", step: null },
    ] as const;
    expect(recordedCloidMotion(history, 10_000, 3_000, true)).toEqual({ clip: "CloidDrive", seconds: 3 });
    expect(recordedCloidMotion(history, 10_000, 5_250, false)).toEqual({ clip: "CloidAct", seconds: 1.25 });
    expect(recordedCloidMotion(history, 10_000, 5_250, true)).toEqual({ clip: "CloidAct", seconds: 1.25 });
    expect(recordedCloidMotion(history, 10_000, 5_250, true, true)).toEqual({ clip: "CloidDrive", seconds: 5.25 });
    expect(recordedCloidMotion(history, 10_000, 10_000, false)).toEqual({ clip: "CloidIdle", seconds: 10 });
  });
});

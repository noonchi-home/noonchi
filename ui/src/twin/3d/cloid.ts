import * as THREE from "three";
import { STEP_LABEL } from "../../../../src/act/labels.ts";
import type { StoredNodeDelivery } from "../../../../src/contract/node-delivery.ts";
import { disposeModel, type ResidentAsset } from "./resident";
import { mugBase, reachMug, rightGrip, type CupReach } from "./cloid-reach";

type Clip = "CloidIdle" | "CloidDrive" | "CloidAct";
export type CloidMotion = { clip: Clip; seconds: number };
type RobotChange = Pick<StoredNodeDelivery, "topic" | "issued_ms" | "robot_state"> & { step?: { label: string } | null };
type Position = { at: readonly [number, number]; yaw: number; gazeYaw?: number };
type Model = { mixer: THREE.AnimationMixer; clips: Record<Clip, THREE.AnimationClip>; eyes: THREE.Object3D | null; grip: ReturnType<typeof rightGrip> };

function eyeAnchor(scene: THREE.Group): THREE.Object3D | null {
  const head = scene.getObjectByName("Head");
  if (!head) return null;
  const eyes = new THREE.Object3D();
  for (const name of ["Open_oval_eye", "Open_oval_eye001"]) {
    const mesh = head.getObjectByName(name);
    if (!(mesh instanceof THREE.Mesh)) return null;
    mesh.geometry.computeBoundingBox();
    const bounds = mesh.geometry.boundingBox;
    if (!bounds || bounds.isEmpty()) return null;
    const center = mesh.localToWorld(bounds.getCenter(new THREE.Vector3()));
    eyes.position.addScaledVector(head.worldToLocal(center), .5);
  }
  head.add(eyes);
  return eyes;
}

export function recordedCloidMotion(events: readonly RobotChange[], startMs: number | undefined, ms: number, moving: boolean, reviewedReach = false): CloidMotion {
  const at = (startMs ?? 0) + ms;
  let current: RobotChange | undefined;
  if (startMs !== undefined) {
    for (const event of events) {
      if (event.topic === "/robot/changes" && event.robot_state !== undefined &&
        event.issued_ms <= at && (!current || current.issued_ms <= event.issued_ms)) current = event;
    }
  }
  if (!reviewedReach && current?.robot_state === "run" && (current.step?.label === STEP_LABEL.pickCup || current.step?.label === STEP_LABEL.placeCup)) {
    return { clip: "CloidAct", seconds: (at - current.issued_ms) / 1000 };
  }
  return { clip: moving ? "CloidDrive" : "CloidIdle", seconds: ms / 1000 };
}

export class CloidView {
  private readonly group = new THREE.Group();
  private model: Model | null = null;
  private state: "idle" | "loading" | "ready" | "unavailable" | "disposed" = "idle";
  private action: THREE.AnimationAction | null = null;
  private liveStart = 0;
  private readonly eyesWorld = new THREE.Vector3();
  private readonly headAxis = new THREE.Vector3();
  private readonly parentRotation = new THREE.Quaternion();
  private readonly headTurn = new THREE.Quaternion();
  private readonly animatedHead = new THREE.Quaternion();
  private aimedHead: THREE.Object3D | null = null;
  private posedReach: ReturnType<typeof reachMug> = [];

  constructor(
    scene: THREE.Scene,
    private readonly load: () => Promise<ResidentAsset>,
    private readonly requestRender: () => void,
    footprint: number,
  ) {
    this.group.name = "CLOiD";
    this.group.visible = false;
    this.group.scale.set(footprint, 1, footprint);
    scene.add(this.group);
  }

  draw(pose: Position | null, walking: boolean, recorded: CloidMotion | null, now: number, reach?: CupReach): void {
    this.group.visible = !!pose && this.model !== null;
    if (!pose || this.state === "disposed") return;
    if (this.state === "idle") this.loadModel();
    if (!this.model) return;
    for (const [bone,rotation] of this.posedReach) bone.quaternion.copy(rotation);
    this.posedReach = [];
    this.aimedHead?.quaternion.copy(this.animatedHead);
    this.aimedHead = null;
    this.group.position.set(pose.at[0], 0, pose.at[1]);
    this.group.rotation.y = THREE.MathUtils.degToRad(90 - pose.yaw);
    const clip = this.model.clips[recorded?.clip ?? (walking ? "CloidDrive" : "CloidIdle")];
    if (!this.action || this.action.getClip() !== clip) {
      this.action?.stop();
      this.action = this.model.mixer.clipAction(clip).reset().play();
      this.action.paused = true;
      this.liveStart = now;
    }
    const seconds = recorded?.seconds ?? (walking ? Math.max(0, (now - this.liveStart) / 1000) : 0);
    this.action.time = clip.name === "CloidAct"
      ? THREE.MathUtils.clamp(seconds, 0, clip.duration)
      : Math.max(0, seconds) % clip.duration;
    this.model.mixer.update(0);
    const head = this.model.eyes?.parent;
    if (head?.parent && pose.gazeYaw !== undefined) {
      this.animatedHead.copy(head.quaternion);
      const worldToParent = head.parent.getWorldQuaternion(this.parentRotation).invert();
      this.headAxis.set(0, 1, 0).applyQuaternion(worldToParent);
      head.quaternion.premultiply(this.headTurn.setFromAxisAngle(this.headAxis,THREE.MathUtils.degToRad(pose.yaw-pose.gazeYaw)));
      this.aimedHead = head;
    }
    if (reach && (reach.kind === "carry" || reach.weight > 0) && this.model.grip) {
      this.posedReach = reachMug(this.group,this.model.grip,reach,head ?? null);
    }
  }

  cupGrip(): [number,number,number] | null {
    if (!this.group.visible) return null;
    const grip = this.model?.grip;
    return grip ? mugBase(this.group,grip).toArray() : null;
  }

  cameraOrigin(): THREE.Vector3 | undefined {
    if (this.group.visible) return this.model?.eyes?.getWorldPosition(this.eyesWorld);
  }

  anchor(): [number,number,number] | null {
    if (!this.group.visible) return null;
    const head = this.model?.eyes?.parent ?? this.group.getObjectByName("Head");
    if (!head) return null;
    const bounds = new THREE.Box3().setFromObject(head,true);
    if (bounds.isEmpty()) return null;
    const center = bounds.getCenter(new THREE.Vector3());
    return [center.x,bounds.max.y,center.z];
  }

  private loadModel(): void {
    this.state = "loading";
    void this.load().then(asset => {
      if (this.state !== "loading") { disposeModel(asset.scene); return; }
      const find = (name: Clip) => asset.animations?.find(clip => clip.name === name && Number.isFinite(clip.duration) && clip.duration > 0);
      const CloidIdle = find("CloidIdle"), CloidDrive = find("CloidDrive"), CloidAct = find("CloidAct");
      if (!CloidIdle || !CloidDrive || !CloidAct) {
        disposeModel(asset.scene);
        this.state = "unavailable";
        return;
      }
      this.model = { mixer: new THREE.AnimationMixer(asset.scene), clips: { CloidIdle, CloidDrive, CloidAct },
        eyes: eyeAnchor(asset.scene), grip:rightGrip(asset.scene) };
      this.state = "ready";
      this.group.add(asset.scene);
      this.requestRender();
    }, () => {
      if (this.state === "loading") this.state = "unavailable";
    });
  }

  dispose(): void {
    if (this.state === "disposed") return;
    this.state = "disposed";
    const asset = this.group.children[0];
    if (asset instanceof THREE.Group && this.model) {
      this.model.mixer.stopAllAction().uncacheRoot(asset);
      disposeModel(asset);
    }
    this.model = null;
    this.action = null;
    this.group.removeFromParent();
    this.group.clear();
  }
}

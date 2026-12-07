import * as THREE from "three";
import { color } from "../../../../src/design/tokens";
import type { TwinEngine } from "./engine";

type Posture = "standing" | "seated";
type Position = readonly [number, number, number];
export type ResidentPose = {kind: Posture; at: Position; heading: number};
export type ResidentPlacement = ResidentPose | {kind: "located"; at: Position}
  | {kind: "walking"; at: Position; heading: number; distance: number; weight: number}
  | {kind: "rising" | "sitting"; at: Position; heading: number; progress: number};
export type ResidentLandmark = {id: string; posture: Posture; label: string; floor?: readonly [number, number] | null; faceSupport?: boolean;
  seatKind?: "dining_chair" | "sofa"};
const MAX_SEAT_TRACK_DISTANCE = 1.1;
const SOFA_SEAT_INSET_M = .22;

function sofaSeat(node: THREE.Object3D, id: string, center: Position, heading: number): Position {
  const forward = new THREE.Vector3(Math.sin(heading),0,Math.cos(heading));
  const anchor = new THREE.Vector3(...center);
  const corner = new THREE.Vector3();
  const cushion = `${id}_seat`;
  let front = -Infinity;
  node.updateWorldMatrix(true,true);
  node.traverse(part => {
    if (!(part instanceof THREE.Mesh) || (part.name !== cushion && !part.name.startsWith(`${cushion}_`))) return;
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    const bounds = part.geometry.boundingBox;
    if (!bounds || bounds.isEmpty()) return;
    const {min,max} = bounds;
    for (const x of [min.x,max.x]) for (const y of [min.y,max.y]) for (const z of [min.z,max.z]) {
      front = Math.max(front,corner.set(x,y,z).applyMatrix4(part.matrixWorld).dot(forward));
    }
  });
  return anchor.addScaledVector(forward,Math.max(0,front-anchor.dot(forward)-SOFA_SEAT_INSET_M)).toArray();
}

export function residentPlacement(engine: Pick<TwinEngine, "find" | "anchor">, landmark: ResidentLandmark | null | undefined,
  measured: readonly [number, number] | null): ResidentPlacement | null {
  const node = landmark && engine.find(landmark.id);
  const front = new THREE.Vector3(0, 0, 1);
  if (node) front.applyQuaternion(node.getWorldQuaternion(new THREE.Quaternion()));
  const heading = Math.atan2(front.x, front.z);
  const seat = landmark && node ? engine.anchor(landmark.id, "seat") : null;
  if (landmark?.posture === "seated" && seat &&
    (!measured || Math.hypot(measured[0] - seat[0], measured[1] - seat[2]) <= MAX_SEAT_TRACK_DISTANCE)) {
    const at = landmark.seatKind === "sofa" && node ? sofaSeat(node,landmark.id,seat,heading) : seat;
    return {kind: "seated", at, heading};
  }
  const standingHeading = node && !seat ? heading + Math.PI : heading;
  const table = node && landmark?.faceSupport ? engine.anchor(landmark.id,"top") : null;
  const headingAt = (x: number, z: number) => table ? Math.atan2(table[0]-x,table[2]-z) : standingHeading;
  if (measured) {
    const at: Position = [measured[0], 0, measured[1]];
    return landmark?.posture === "standing" ? {kind: "standing", at, heading: headingAt(at[0],at[2])} : {kind: "located", at};
  }
  if (landmark?.posture !== "standing" || !node) return null;
  if (landmark.floor) return {kind: "standing", at: [landmark.floor[0],0,landmark.floor[1]], heading: headingAt(...landmark.floor)};
  const bounds = new THREE.Box3().setFromObject(node);
  if (bounds.isEmpty()) return null;
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const offset = (Math.abs(front.x) * size.x + Math.abs(front.z) * size.z) / 2 + .24;
  center.addScaledVector(front, offset);
  return {kind: "standing", at: [center.x, 0, center.z], heading: standingHeading};
}

export type ResidentAsset = {scene: THREE.Group; animations?: readonly THREE.AnimationClip[]};
const NOMINAL_SEAT_HEIGHT = .44;

type ClipName = "StandIdle" | "SitIdle" | "SitDown" | "StandUp";
type Leg = {thigh: THREE.Bone; shin: THREE.Bone; foot: THREE.Bone; arm: THREE.Bone | null; phase: number};
type Model = {kind: "ready"; scene: THREE.Group; mixer: THREE.AnimationMixer; clips: Record<ClipName, THREE.AnimationClip>;
  legs: Leg[]; pelvis: THREE.Bone | null};
type ModelState = Model | {kind: "idle" | "loading" | "unavailable" | "disposed"};
type Transition = {from: ResidentPose; to: ResidentPose; clip: THREE.AnimationClip; start?: number};

function readModel(asset: ResidentAsset): Model | null {
  const clip = (name: ClipName) => asset.animations?.find(c => c.name === name && Number.isFinite(c.duration) && c.duration > 0);
  const StandIdle = clip("StandIdle"), SitIdle = clip("SitIdle"), SitDown = clip("SitDown"), StandUp = clip("StandUp");
  let skinned = false;
  asset.scene.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) {
      skinned = true;
      // Three's default bounds stay at the first sampled pose.
      node.frustumCulled = false;
    }
  });
  if (!skinned || !StandIdle || !SitIdle || !SitDown || !StandUp) return null;
  const legs = ["L", "R"].flatMap((side,index) => {
    const thigh = asset.scene.getObjectByName("Thigh" + side);
    const shin = asset.scene.getObjectByName("Shin" + side);
    const foot = asset.scene.getObjectByName("Foot" + side);
    const arm = asset.scene.getObjectByName("UpperArm" + side);
    return thigh instanceof THREE.Bone && shin instanceof THREE.Bone && foot instanceof THREE.Bone
      ? [{thigh,shin,foot,arm:arm instanceof THREE.Bone ? arm : null,phase:index*.5}] : [];
  });
  const pelvis = asset.scene.getObjectByName("Pelvis");
  return {kind:"ready",scene:asset.scene,mixer:new THREE.AnimationMixer(asset.scene),clips:{StandIdle,SitIdle,SitDown,StandUp},
    legs,pelvis:pelvis instanceof THREE.Bone ? pelvis : null};
}

export function disposeModel(scene: THREE.Group) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  const images = new Set<ImageBitmap>();
  scene.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) skeletons.add(node.skeleton);
    if (!(node instanceof THREE.Mesh)) return;
    geometries.add(node.geometry);
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const skeleton of skeletons) skeleton.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    const image = texture.source.data;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) images.add(image);
    texture.dispose();
  }
  for (const image of images) image.close();
}

function samePlacement(a: ResidentPlacement | null, b: ResidentPlacement | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind || !a.at.every((value,index) => value === b.at[index])) return false;
  if (a.kind === "located" || b.kind === "located") return true;
  if (a.heading !== b.heading) return false;
  if (a.kind === "walking" && b.kind === "walking") return a.distance === b.distance && a.weight === b.weight;
  if ("progress" in a && "progress" in b) return a.progress === b.progress;
  return true;
}

function isPose(placement: ResidentPlacement | null): placement is ResidentPose {
  return placement?.kind === "standing" || placement?.kind === "seated";
}

function nearSeat(a: ResidentPose, b: ResidentPose): boolean {
  const seat = a.kind === "seated" ? a : b;
  const stand = a.kind === "standing" ? a : b;
  const dx = stand.at[0] - seat.at[0], dz = stand.at[2] - seat.at[2];
  const sin = Math.sin(seat.heading), cos = Math.cos(seat.heading);
  const forward = dx * sin + dz * cos;
  const side = dx * cos - dz * sin;
  return forward >= -.12 && forward <= .9 && Math.abs(side) <= .45;
}

export function residentSeatOffset(pose: ResidentPose) {
  return pose.kind === "seated" ? pose.at[1] - NOMINAL_SEAT_HEIGHT : 0;
}

function aimBone(bone: THREE.Bone, before: THREE.Vector3, after: THREE.Vector3) {
  turnBone(bone,new THREE.Quaternion().setFromUnitVectors(before.normalize(),after.normalize()));
}

function turnBone(bone: THREE.Bone, turn: THREE.Quaternion) {
  if (!bone.parent) return;
  const world = bone.getWorldQuaternion(new THREE.Quaternion());
  const inverseParent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(inverseParent.multiply(turn).multiply(world));
  bone.updateWorldMatrix(false, true);
}

function fitLimb(first: THREE.Bone, second: THREE.Bone, end: THREE.Bone, target: THREE.Vector3, bendHint?: THREE.Vector3) {
  const origin = first.getWorldPosition(new THREE.Vector3());
  const joint = second.getWorldPosition(new THREE.Vector3());
  const endpoint = end.getWorldPosition(new THREE.Vector3());
  const endRotation = end.getWorldQuaternion(new THREE.Quaternion());
  const upper = joint.distanceTo(origin);
  const lower = endpoint.distanceTo(joint);
  const direction = target.sub(origin);
  const distance = direction.length();
  if (distance < 1e-5) return;
  direction.divideScalar(distance);
  const towardJoint = joint.sub(origin);
  const bend = (bendHint ?? towardJoint).clone();
  bend.addScaledVector(direction,-bend.dot(direction));
  if (bend.lengthSq() < 1e-10) return;
  bend.normalize();
  const reach = THREE.MathUtils.clamp(distance, Math.abs(upper - lower) + 1e-5, upper + lower - 1e-5);
  const along = (upper * upper + reach * reach - lower * lower) / (2 * reach);
  const newJoint = direction.clone().multiplyScalar(along).addScaledVector(bend, Math.sqrt(Math.max(0, upper * upper - along * along)));
  const newSecond = direction.multiplyScalar(reach).sub(newJoint);
  aimBone(first, towardJoint, newJoint);
  aimBone(second, end.getWorldPosition(new THREE.Vector3()).sub(second.getWorldPosition(new THREE.Vector3())), newSecond);
  end.quaternion.copy(second.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(endRotation));
}

const WALK_CYCLE_M = .92;
const STANCE = .62;

export class ResidentView {
  private readonly group = new THREE.Group();
  private readonly marker = new THREE.Mesh(new THREE.RingGeometry(.09, .15, 24),
    new THREE.MeshBasicMaterial({color: color["mask-person"], toneMapped: false}));
  private readonly load: () => Promise<ResidentAsset>;
  private readonly requestRender: () => void;
  private readonly footprint: number;
  private model: ModelState = {kind: "idle"};
  private placement: ResidentPlacement | null = null;
  private transition: Transition | null = null;
  private action: THREE.AnimationAction | null = null;
  private readonly authoredRotations = new Map<THREE.Bone, THREE.Quaternion>();
  private authoredPelvis: THREE.Vector3 | null = null;
  private cupArm: {bone:THREE.Bone; rotation:THREE.Quaternion}[] = [];

  constructor({scene, load, requestRender, footprint = 1}: {
    scene: THREE.Scene; load: () => Promise<ResidentAsset>; requestRender: () => void; footprint?: number;
  }) {
    this.load = load;
    this.requestRender = requestRender;
    this.footprint = footprint;
    this.group.scale.set(footprint, 1, footprint);
    this.group.name = "거주자";
    this.group.visible = false;
    this.marker.name = "거주자 위치";
    this.marker.visible = false;
    this.marker.rotation.x = -Math.PI / 2;
    scene.add(this.group, this.marker);
  }

  prepare() {
    if (this.model.kind === "idle") this.loadModel();
  }

  set(placement: ResidentPlacement | null, animate: boolean) {
    if (this.model.kind === "disposed") return;
    if (samePlacement(this.placement, placement)) {
      if (animate || !this.transition) return;
      this.showCurrent();
    } else {
      const previous = this.placement;
      this.placement = placement;
      if (placement && placement.kind !== "located") this.prepare();
      if (animate && this.transition && placement && placement.kind === this.transition.to.kind &&
        Math.hypot(placement.at[0] - this.transition.to.at[0], placement.at[2] - this.transition.to.at[2]) <= .18) return;
      if (animate && !this.transition && this.model.kind === "ready" && isPose(previous) && isPose(placement) &&
        previous.kind !== placement.kind && nearSeat(previous, placement)) {
        const clip = this.model.clips[placement.kind === "seated" ? "SitDown" : "StandUp"];
        this.transition = {from: previous, to: placement, clip};
        this.sample(this.model, clip, 0, residentSeatOffset(previous));
      } else {
        this.showCurrent();
      }
    }
    this.requestRender();
  }

  anchor(): [number, number, number] | null {
    if (this.marker.visible) return this.marker.getWorldPosition(new THREE.Vector3()).toArray();
    if (!this.group.visible || this.model.kind !== "ready" || !this.model.pelvis) return null;
    const at = this.model.pelvis.getWorldPosition(new THREE.Vector3());
    at.y += .28;
    return at.toArray();
  }

  cupGrip(): [number,number,number] | null {
    if (!this.group.visible) return null;
    const hand = this.group.getObjectByName("HandR");
    if (!hand) return null;
    const forward = new THREE.Vector3(0,0,.055).applyQuaternion(this.group.quaternion);
    return hand.getWorldPosition(new THREE.Vector3()).add(forward).add(new THREE.Vector3(0,-.05,0)).toArray();
  }

  poseCupLift(lift: number | undefined): void {
    this.restoreCupArm();
    if (lift === undefined || this.model.kind !== "ready" || this.placement?.kind !== "seated") return;
    const {scene} = this.model;
    const shoulder = scene.getObjectByName("UpperArmR");
    const elbow = scene.getObjectByName("ForearmR");
    const hand = scene.getObjectByName("HandR");
    if (!(shoulder instanceof THREE.Bone) || !(elbow instanceof THREE.Bone) || !(hand instanceof THREE.Bone)) return;
    const table = new THREE.Vector3(-.16,.79,.49);
    const mouth = new THREE.Vector3(-.067,1.12,.15);
    const target = this.group.localToWorld(table.lerp(mouth,lift));
    const bend = new THREE.Vector3(-.7,-1,.15).applyQuaternion(this.group.quaternion);
    this.cupArm = [shoulder,elbow,hand].map(bone => ({bone,rotation:bone.quaternion.clone()}));
    fitLimb(shoulder,elbow,hand,target,bend);
  }

  private restoreCupArm(): void {
    for (const {bone,rotation} of this.cupArm) bone.quaternion.copy(rotation);
    this.cupArm.length = 0;
  }

  recordedMoving(): boolean {
    return this.placement?.kind === "walking" || this.placement?.kind === "rising" || this.placement?.kind === "sitting";
  }

  tick(now: number): boolean {
    const motion = this.transition;
    if (!motion || this.model.kind !== "ready") return false;
    motion.start ??= now;
    const t = (now - motion.start) / (motion.clip.duration * 1000);
    if (t < 0 || t >= 1) {
      this.showCurrent();
      return false;
    }
    const lerp = THREE.MathUtils.lerp;
    const turn = Math.atan2(Math.sin(motion.to.heading - motion.from.heading), Math.cos(motion.to.heading - motion.from.heading));
    const offset = lerp(residentSeatOffset(motion.from), residentSeatOffset(motion.to), t);
    this.group.position.set(lerp(motion.from.at[0], motion.to.at[0], t), offset, lerp(motion.from.at[2], motion.to.at[2], t));
    this.group.rotation.y = motion.from.heading + turn * t;
    this.sample(this.model, motion.clip, t * motion.clip.duration, offset);
    return true;
  }

  dispose() {
    if (this.model.kind === "disposed") return;
    if (this.model.kind === "ready") {
      this.model.mixer.stopAllAction();
      this.model.mixer.uncacheRoot(this.model.scene);
      disposeModel(this.model.scene);
    }
    this.model = {kind: "disposed"};
    this.action = null;
    this.transition = null;
    this.authoredRotations.clear();
    this.authoredPelvis = null;
    this.group.removeFromParent();
    this.group.clear();
    this.marker.removeFromParent();
    this.marker.geometry.dispose();
    this.marker.material.dispose();
  }

  private loadModel() {
    this.model = {kind: "loading"};
    void this.load().then(asset => {
      if (this.model.kind !== "loading") { disposeModel(asset.scene); return; }
      const model = readModel(asset);
      if (!model) {
        disposeModel(asset.scene);
        this.model = {kind: "unavailable"};
        return;
      }
      this.model = model;
      this.group.add(model.scene);
      this.showCurrent();
      this.requestRender();
    }, () => {
      if (this.model.kind === "loading") this.model = {kind: "unavailable"};
    });
  }

  private showCurrent() {
    this.transition = null;
    const placement = this.placement;
    this.group.visible = false;
    this.marker.visible = false;
    if (!placement) return;
    const [x, y, z] = placement.at;
    if (placement.kind === "located" || this.model.kind !== "ready") {
      this.marker.position.set(x, y + .012, z);
      this.marker.visible = true;
      return;
    }
    this.group.rotation.y = placement.heading;
    if (placement.kind === "walking") {
      this.group.position.set(x,0,z);
      this.sample(this.model,this.model.clips.StandIdle,0,0);
      this.walk(this.model,placement);
    } else if ("progress" in placement) {
      const clip = this.model.clips[placement.kind === "rising" ? "StandUp" : "SitDown"];
      this.group.position.set(x,y,z);
      this.sample(this.model,clip,Math.min(.99999,placement.progress)*clip.duration,y);
    } else {
      const offset = residentSeatOffset(placement);
      this.group.position.set(x,offset,z);
      this.sample(this.model,this.model.clips[placement.kind === "seated" ? "SitIdle" : "StandIdle"],0,offset);
    }
    this.group.visible = true;
  }

  private sample(model: Model, clip: THREE.AnimationClip, time: number, offset: number) {
    this.restoreCupArm();
    // The mixer skips writing values that match the last sample.
    for (const [bone, rotation] of this.authoredRotations) bone.quaternion.copy(rotation);
    this.authoredRotations.clear();
    if (this.authoredPelvis) model.pelvis?.position.copy(this.authoredPelvis);
    this.authoredPelvis = null;
    if (this.action?.getClip() !== clip) {
      this.action?.stop();
      this.action = model.mixer.clipAction(clip).reset().play();
    }
    this.action.time = time;
    model.mixer.update(0);
    if (Math.abs(offset) > .001) {
      this.group.scale.set(1, 1, 1);
      this.group.updateMatrixWorld(true);
      for (const leg of model.legs) {
        for (const bone of [leg.thigh, leg.shin, leg.foot]) this.authoredRotations.set(bone, bone.quaternion.clone());
        const target = leg.foot.getWorldPosition(new THREE.Vector3());
        target.y -= offset;
        fitLimb(leg.thigh,leg.shin,leg.foot,target);
      }
      this.group.scale.set(this.footprint, 1, this.footprint);
    }
  }

  private walk(model: Model, {distance,heading,weight}: Extract<ResidentPlacement,{kind:"walking"}>) {
    const pelvis = model.pelvis;
    if (!pelvis?.parent || weight <= 0) return;
    const forward = new THREE.Vector3(Math.sin(heading),0,Math.cos(heading));
    const side = new THREE.Vector3(Math.cos(heading),0,-Math.sin(heading));
    const cycle = distance/WALK_CYCLE_M;
    const reach = WALK_CYCLE_M*STANCE*.5;
    this.group.scale.set(1,1,1);
    this.group.updateMatrixWorld(true);
    const steps = model.legs.map(leg => ({leg, ankle:leg.foot.getWorldPosition(new THREE.Vector3())}));
    this.authoredPelvis = pelvis.position.clone();
    const hips = pelvis.getWorldPosition(new THREE.Vector3());
    const mapScale = 1/this.footprint;
    hips.y -= (.047 + .16*(mapScale-1) + .019*Math.cos(4*Math.PI*cycle))*weight;
    pelvis.position.copy(pelvis.parent.worldToLocal(hips));
    pelvis.updateWorldMatrix(false,true);
    for (const {leg,ankle} of steps) {
      const phase = (cycle+leg.phase)%1;
      const swing = THREE.MathUtils.clamp((phase-STANCE)/(1-STANCE),0,1);
      const position = phase < STANCE ? reach-phase*WALK_CYCLE_M : THREE.MathUtils.lerp(-reach,reach,THREE.MathUtils.smoothstep(swing,0,1));
      // During stance the foot travels backward by the distance the root travels forward.
      const target = ankle.addScaledVector(forward,position*weight*mapScale);
      target.y += .095*Math.sin(Math.PI*swing)*weight;
      for (const bone of [leg.thigh,leg.shin,leg.foot]) this.authoredRotations.set(bone,bone.quaternion.clone());
      fitLimb(leg.thigh,leg.shin,leg.foot,target,forward);
      if (leg.arm) {
        this.authoredRotations.set(leg.arm,leg.arm.quaternion.clone());
        const angle = .36*Math.cos(phase*2*Math.PI)*weight;
        turnBone(leg.arm,new THREE.Quaternion().setFromAxisAngle(side,angle));
      }
    }
    this.group.scale.set(this.footprint,1,this.footprint);
  }
}

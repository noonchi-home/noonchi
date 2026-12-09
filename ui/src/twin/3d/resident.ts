import * as THREE from "three";
import { color } from "../../../../src/design/tokens";
import { ContactShadow } from "./contact-shadow";
import type { TwinEngine } from "./engine";
import { DINING_MUG_YAW, MUG_HANDLE_X, MUG_HANDLE_Y, MUG_RIM_HEIGHT, MUG_RIM_RADIUS } from "./mug";
import type { Body } from "./see-through";

type Posture = "standing" | "seated";
type Position = readonly [number, number, number];
export type ResidentFeet = {center: Position; spread: number; stride?:number};
export type ResidentCupMotion = {table: Position; reach: number; lift: number; tilt: number};
export type ResidentPose = {kind: Posture; at: Position; heading: number; feet?: ResidentFeet};
export type ResidentPlacement = ResidentPose | {kind: "located"; at: Position}
  | {kind: "walking"; at: Position; heading: number; distance: number; weight: number; stepHeading?: number}
  | {kind: "rising" | "sitting"; at: Position; heading: number; progress: number; feet?: ResidentFeet};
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
type Leg = {thigh: THREE.Bone; shin: THREE.Bone; foot: THREE.Bone; arm: THREE.Bone | null; phase: number; floorRotation: THREE.Quaternion};
type HeadMesh = {mesh: THREE.SkinnedMesh; vertices: number[]};
type Model = {kind: "ready"; scene: THREE.Group; mixer: THREE.AnimationMixer; clips: Record<ClipName, THREE.AnimationClip>;
  legs: Leg[]; pelvis: THREE.Bone | null; head: HeadMesh[]};
type ModelState = Model | {kind: "idle" | "loading" | "unavailable" | "disposed"};
type Transition = {from: ResidentPose; to: ResidentPose; clip: THREE.AnimationClip; start?: number};

function readModel(asset: ResidentAsset): Model | null {
  const clip = (name: ClipName) => asset.animations?.find(c => c.name === name && Number.isFinite(c.duration) && c.duration > 0);
  const StandIdle = clip("StandIdle"), SitIdle = clip("SitIdle"), SitDown = clip("SitDown"), StandUp = clip("StandUp");
  let skinned = false;
  const head = asset.scene.getObjectByName("Head");
  const headMeshes: HeadMesh[] = [];
  const indices = new THREE.Vector4();
  const weights = new THREE.Vector4();
  asset.scene.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) {
      skinned = true;
      // Three's default bounds stay at the first sampled pose.
      node.frustumCulled = false;
      const joint = head instanceof THREE.Bone ? node.skeleton.bones.indexOf(head) : -1;
      const skinIndex = node.geometry.getAttribute("skinIndex");
      const skinWeight = node.geometry.getAttribute("skinWeight");
      if (joint < 0 || !skinIndex || !skinWeight) return;
      const vertices: number[] = [];
      for (let i = 0; i < skinIndex.count; i++) {
        indices.fromBufferAttribute(skinIndex,i);
        weights.fromBufferAttribute(skinWeight,i);
        for (let slot = 0; slot < 4; slot++) {
          if (indices.getComponent(slot) !== joint || weights.getComponent(slot) <= 0) continue;
          vertices.push(i);
          break;
        }
      }
      if (vertices.length) headMeshes.push({mesh:node,vertices});
    }
  });
  if (!skinned || !StandIdle || !SitIdle || !SitDown || !StandUp) return null;
  const mixer = new THREE.AnimationMixer(asset.scene);
  mixer.clipAction(StandIdle).play();
  mixer.update(0);
  const modelInverse = asset.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
  const legs = ["L", "R"].flatMap((side,index) => {
    const thigh = asset.scene.getObjectByName("Thigh" + side);
    const shin = asset.scene.getObjectByName("Shin" + side);
    const foot = asset.scene.getObjectByName("Foot" + side);
    const arm = asset.scene.getObjectByName("UpperArm" + side);
    return thigh instanceof THREE.Bone && shin instanceof THREE.Bone && foot instanceof THREE.Bone
      ? [{thigh,shin,foot,arm:arm instanceof THREE.Bone ? arm : null,phase:index*.5,
        floorRotation:modelInverse.clone().multiply(foot.getWorldQuaternion(new THREE.Quaternion()))}] : [];
  });
  mixer.stopAllAction();
  const pelvis = asset.scene.getObjectByName("Pelvis");
  return {kind:"ready",scene:asset.scene,mixer,clips:{StandIdle,SitIdle,SitDown,StandUp},
    legs,pelvis:pelvis instanceof THREE.Bone ? pelvis : null,head:headMeshes};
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
  if (a.kind === "walking" && b.kind === "walking") return a.distance === b.distance && a.weight === b.weight && a.stepHeading === b.stepHeading;
  const firstFeet = "feet" in a ? a.feet : undefined;
  const secondFeet = "feet" in b ? b.feet : undefined;
  if (firstFeet !== secondFeet && (!firstFeet || !secondFeet || firstFeet.spread !== secondFeet.spread ||
      firstFeet.stride !== secondFeet.stride || !firstFeet.center.every((value,index) => value === secondFeet.center[index]))) return false;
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
const PALM = new THREE.Vector3(0,.053,0);
const HANDLE = new THREE.Vector3(MUG_HANDLE_X+.019,MUG_HANDLE_Y,0);
const UP = new THREE.Vector3(0,1,0);
/** Most the hand's finger axis may turn away from the forearm while holding the mug (rad); the relaxed seated hand already sits ~19° off. */
const WRIST_BEND = THREE.MathUtils.degToRad(22);

/** `hand` turned the least amount that brings its finger axis within `limit` of `forearm`. */
function withinBend(hand: THREE.Quaternion, forearm: THREE.Vector3, limit: number) {
  const fingers = UP.clone().applyQuaternion(hand);
  const angle = fingers.angleTo(forearm);
  if (angle <= limit) return hand.clone();
  const axis = new THREE.Vector3().crossVectors(forearm,fingers);
  if (axis.lengthSq() < 1e-10) return hand.clone();
  const allowed = forearm.clone().applyAxisAngle(axis.normalize(),limit);
  return new THREE.Quaternion().setFromUnitVectors(fingers,allowed).multiply(hand);
}
/**
 * The shipped avatar's foot around its ankle bone (m): the sole reaches `side` outward and `half` fore and aft of a point `ahead` of the ankle.
 * The floor shadow spreads `reach` times that. It fades as the lower ankle rises from `lifted` to `gone` (a standing ankle is at .09).
 * The shadow the body casts is `body` wide (half-width) and as tall as the head bone plus `crown`.
 */
const FOOT = {side:.08, half:.125, ahead:.045, reach:1.7, lifted:.16, gone:.5, body:.17, crown:.2};
/** How high the resident's head reaches (m), standing and seated. */
const STANDING_M = 1.7;
const SEATED_M = 1.3;
/** Half the resident's width (m). */
const BODY_RADIUS_M = .22;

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
  private cupBones: {bone:THREE.Bone; rotation:THREE.Quaternion}[] = [];
  private posedCup: {at:[number,number,number]; rotation:THREE.Quaternion} | null = null;
  private readonly shadow: ContactShadow;
  private crown: THREE.Object3D | null | undefined;

  /** sun: the direction to the baked home's sun, for the shadow the resident casts. */
  constructor({scene, load, requestRender, footprint = 1, sun}: {
    scene: THREE.Scene; load: () => Promise<ResidentAsset>; requestRender: () => void; footprint?: number;
    sun?: readonly [number, number, number];
  }) {
    this.shadow = new ContactShadow(sun);
    this.load = load;
    this.requestRender = requestRender;
    this.footprint = footprint;
    this.group.scale.set(footprint, 1, footprint);
    this.group.name = "거주자";
    this.group.visible = false;
    this.marker.name = "거주자 위치";
    this.marker.visible = false;
    this.marker.rotation.x = -Math.PI / 2;
    scene.add(this.group, this.marker, this.shadow.group);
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
        this.ground();
      } else {
        this.showCurrent();
      }
    }
    this.requestRender();
  }

  /** The column the resident's body fills (m): from the floor, or from the seat while seated, to the head. Null while hidden. */
  body(): Body | null {
    if (!this.group.visible) return null;
    const seated = !this.transition && this.placement?.kind === "seated";
    return {x:this.group.position.x, z:this.group.position.z, bottom:seated ? NOMINAL_SEAT_HEIGHT : 0, top:seated ? SEATED_M : STANDING_M, radius:BODY_RADIUS_M};
  }

  anchor(): [number, number, number] | null {
    if (!this.group.visible || this.model.kind !== "ready" || !this.model.head.length) return null;
    this.group.updateMatrixWorld(true);
    const point = new THREE.Vector3();
    const crown = new THREE.Vector3(0,-Infinity,0);
    for (const {mesh,vertices} of this.model.head) {
      for (const vertex of vertices) {
        mesh.getVertexPosition(vertex,point).applyMatrix4(mesh.matrixWorld);
        if (point.y > crown.y) crown.copy(point);
      }
    }
    return crown.toArray();
  }

  cupGrip(): [number,number,number] | null {
    if (!this.group.visible) return null;
    if (this.posedCup) return this.posedCup.at;
    const hand = this.group.getObjectByName("HandR");
    if (!hand) return null;
    const forward = new THREE.Vector3(0,0,.055).applyQuaternion(this.group.quaternion);
    return hand.getWorldPosition(new THREE.Vector3()).add(forward).add(new THREE.Vector3(0,-.05,0)).toArray();
  }

  cupRotation(): THREE.Quaternion | undefined {
    return this.posedCup?.rotation;
  }

  poseCup(motion: ResidentCupMotion | undefined): void {
    this.restoreCupPose();
    if (!motion || motion.reach <= 0 || this.model.kind !== "ready" || this.placement?.kind !== "seated") return;
    const {scene} = this.model;
    const shoulder = scene.getObjectByName("UpperArmR");
    const elbow = scene.getObjectByName("ForearmR");
    const hand = scene.getObjectByName("HandR");
    const spine = scene.getObjectByName("Spine");
    const head = scene.getObjectByName("Head");
    if (!(shoulder instanceof THREE.Bone) || !(elbow instanceof THREE.Bone) || !(hand instanceof THREE.Bone) ||
      !(spine instanceof THREE.Bone) || !(head instanceof THREE.Bone)) return;
    const {table,reach,lift,tilt} = motion;
    this.cupBones = [shoulder,elbow,hand,spine,head].map(bone => ({bone,rotation:bone.quaternion.clone()}));
    spine.rotateX(.69*THREE.MathUtils.smoothstep(reach,.12,.93)*(1-lift));
    head.rotateX(-.16*tilt);
    const forward = new THREE.Vector3(0,0,1).applyQuaternion(this.group.quaternion);
    const side = new THREE.Vector3(1,0,0).applyQuaternion(this.group.quaternion);
    const tiltRotation = new THREE.Quaternion().setFromAxisAngle(side,-tilt);
    const rotation = tiltRotation.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP,DINING_MUG_YAW));
    const mouth = head.localToWorld(new THREE.Vector3(0,.019,.074));
    const rimPoint = UP.clone().multiplyScalar(MUG_RIM_HEIGHT).addScaledVector(forward,-MUG_RIM_RADIUS).applyQuaternion(tiltRotation);
    const origin = new THREE.Vector3(...table).lerp(mouth.sub(rimPoint),lift);
    origin.y += .075*Math.sin(Math.PI*lift);
    const handle = HANDLE.clone().applyQuaternion(rotation);
    const palmTarget = this.group.worldToLocal(origin.add(handle));
    this.group.scale.setScalar(1);
    this.group.updateMatrixWorld(true);
    const restHand = hand.getWorldQuaternion(new THREE.Quaternion());
    const fingers = new THREE.Vector3(-1,0,0).applyQuaternion(rotation);
    const handRotation = new THREE.Quaternion().setFromUnitVectors(UP.clone().applyQuaternion(restHand),fingers)
      .multiply(restHand);
    const extend = THREE.MathUtils.smoothstep(reach,.19,.99);
    const restWrist = hand.getWorldPosition(new THREE.Vector3());
    const bend = elbow.getWorldPosition(new THREE.Vector3()).sub(shoulder.getWorldPosition(new THREE.Vector3())).normalize()
      .lerp(new THREE.Vector3(-1,-.62,.15).normalize().applyQuaternion(this.group.quaternion),extend);
    const grip = restHand.clone().slerp(handRotation,extend);
    const arm = [shoulder,elbow,hand].map(bone => bone.quaternion.clone());
    let held = grip.clone();
    // The grip alone ignores where the forearm can come from and bent the wrist ~80° while drinking: keep the hand
    // within WRIST_BEND of the forearm, refit the arm so the palm still meets the handle, and repeat until both agree.
    for (let pass = 0; pass < 4; pass++) {
      [shoulder,elbow,hand].forEach((bone,i) => bone.quaternion.copy(arm[i]!));
      this.group.updateMatrixWorld(true);
      const wrist = this.group.localToWorld(palmTarget.clone()).sub(PALM.clone().applyQuaternion(held));
      const target = restWrist.clone().lerp(wrist,extend);
      target.y += .14*Math.sin(Math.PI*reach);
      fitLimb(shoulder,elbow,hand,target,bend);
      const forearm = hand.getWorldPosition(new THREE.Vector3()).sub(elbow.getWorldPosition(new THREE.Vector3())).normalize();
      held = withinBend(grip,forearm,WRIST_BEND);
    }
    hand.quaternion.copy(elbow.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(held));
    this.group.scale.set(this.footprint,1,this.footprint);
    this.posedCup = {at:hand.localToWorld(PALM.clone()).sub(handle).toArray(),rotation};
  }

  private restoreCupPose(): void {
    for (const {bone,rotation} of this.cupBones) bone.quaternion.copy(rotation);
    this.cupBones.length = 0;
    this.posedCup = null;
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
    this.ground();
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
    this.shadow.dispose();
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
    this.shadow.set(null);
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
      this.sample(this.model,clip,Math.min(.99999,placement.progress)*clip.duration,y,placement.feet);
      if (placement.feet) {
        const load = placement.kind === "rising" ? 1-placement.progress : placement.progress;
        const hinge = .37*THREE.MathUtils.smoothstep(load,0,.30)*(1-THREE.MathUtils.smoothstep(load,.48,.96));
        const spine = this.model.scene.getObjectByName("Spine");
        if (spine instanceof THREE.Bone) {
          const side = new THREE.Vector3(1,0,0).applyQuaternion(this.group.quaternion);
          this.authoredRotations.set(spine,spine.quaternion.clone());
          turnBone(spine,new THREE.Quaternion().setFromAxisAngle(side,hinge));
        }
      }
    } else {
      const offset = residentSeatOffset(placement);
      this.group.position.set(x,offset,z);
      this.sample(this.model,this.model.clips[placement.kind === "seated" ? "SitIdle" : "StandIdle"],0,offset,placement.feet);
    }
    this.group.visible = true;
    this.ground();
  }

  /**
   * Lays the floor shadow under both feet: wider when they are apart, gone when they are off the floor.
   * Unless seated (the body then rests on the seat, not the floor), the body also casts its shadow from there.
   */
  private ground() {
    const legs = this.model.kind === "ready" ? this.model.legs : [];
    if (legs.length < 2) { this.shadow.set(null); return; }
    this.group.updateMatrixWorld(true);
    const [a,b] = legs.map(leg => leg.foot.getWorldPosition(new THREE.Vector3())) as [THREE.Vector3,THREE.Vector3];
    const heading = this.group.rotation.y;
    const forward = new THREE.Vector3(Math.sin(heading),0,Math.cos(heading));
    const side = new THREE.Vector3(forward.z,0,-forward.x);
    const between = b.clone().sub(a);
    const centre = a.clone().add(b).multiplyScalar(.5).addScaledVector(forward,FOOT.ahead*this.footprint);
    const seated = !this.transition && this.placement?.kind === "seated";
    if (this.crown === undefined && this.model.kind === "ready") this.crown = this.model.scene.getObjectByName("Head") ?? null;
    const head = seated ? null : this.crown;
    this.shadow.set({
      x:centre.x, z:centre.z, heading,
      across:(Math.abs(between.dot(side))/2 + FOOT.side*this.footprint)*FOOT.reach,
      along:(Math.abs(between.dot(forward))/2 + FOOT.half*this.footprint)*FOOT.reach,
      strength:1 - THREE.MathUtils.smoothstep(Math.min(a.y,b.y),FOOT.lifted,FOOT.gone),
      ...(head ? {body:{radius:FOOT.body*this.footprint, height:head.getWorldPosition(new THREE.Vector3()).y + FOOT.crown}} : {}),
    });
  }

  private sample(model: Model, clip: THREE.AnimationClip, time: number, offset: number, feet?: ResidentFeet) {
    this.restoreCupPose();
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
    if (feet) {
      const forward = new THREE.Vector3(0,0,1).applyQuaternion(this.group.quaternion);
      const side = new THREE.Vector3(1,0,0).applyQuaternion(this.group.quaternion);
      const targets = model.legs.map(leg => this.group.worldToLocal(new THREE.Vector3(...feet.center)
        .addScaledVector(side,(leg.phase === 0 ? 1 : -1)*feet.spread)
        .addScaledVector(forward,(leg.phase === 0 ? 1 : -1)*(feet.stride ?? 0))));
      this.group.scale.setScalar(1);
      this.group.updateMatrixWorld(true);
      const heading = this.group.getWorldQuaternion(new THREE.Quaternion());
      for (const [index,leg] of model.legs.entries()) {
        for (const bone of [leg.thigh,leg.shin,leg.foot]) this.authoredRotations.set(bone,bone.quaternion.clone());
        fitLimb(leg.thigh,leg.shin,leg.foot,this.group.localToWorld(targets[index]!),forward);
        leg.foot.quaternion.copy(leg.shin.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(heading).multiply(leg.floorRotation));
      }
      this.group.scale.set(this.footprint,1,this.footprint);
    } else if (Math.abs(offset) > .001) {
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

  private walk(model: Model, {distance,heading,weight,stepHeading}: Extract<ResidentPlacement,{kind:"walking"}>) {
    const pelvis = model.pelvis;
    if (!pelvis?.parent || weight <= 0) return;
    const travel = stepHeading ?? heading;
    const forward = new THREE.Vector3(Math.sin(travel),0,Math.cos(travel));
    const knee = new THREE.Vector3(Math.sin(heading),0,Math.cos(heading));
    const side = new THREE.Vector3(Math.cos(heading),0,-Math.sin(heading));
    const cycleLength = stepHeading === undefined ? WALK_CYCLE_M : .46;
    const cycle = distance/cycleLength;
    const reach = cycleLength*STANCE*.5;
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
      const position = phase < STANCE ? reach-phase*cycleLength : THREE.MathUtils.lerp(-reach,reach,THREE.MathUtils.smoothstep(swing,0,1));
      // During stance the foot travels backward by the distance the root travels forward.
      const target = ankle.addScaledVector(forward,position*weight*mapScale);
      target.y += .095*Math.sin(Math.PI*swing)*weight;
      for (const bone of [leg.thigh,leg.shin,leg.foot]) this.authoredRotations.set(bone,bone.quaternion.clone());
      fitLimb(leg.thigh,leg.shin,leg.foot,target,knee);
      if (leg.arm) {
        this.authoredRotations.set(leg.arm,leg.arm.quaternion.clone());
        const angle = (stepHeading === undefined ? .36 : .12)*Math.cos(phase*2*Math.PI)*weight;
        turnBone(leg.arm,new THREE.Quaternion().setFromAxisAngle(side,angle));
      }
    }
    this.group.scale.set(this.footprint,1,this.footprint);
  }
}

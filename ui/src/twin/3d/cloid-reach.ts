import * as THREE from "three";

type Point = readonly [number,number,number];
export type CupReach = {kind:"carry"} | {
  kind:"surface";
  at:Point;
  outside:number;
  height:number;
  weight:number;
  surface:"top"|"basin";
  from:"idle"|"carry";
};

type Pad = {mesh:THREE.Mesh; at:THREE.Vector3};

type Grip = {torso:THREE.Bone; shoulder:THREE.Bone; elbow:THREE.Bone; wrist:THREE.Bone;
  finger:Pad; thumb:Pad};

function pad(model: THREE.Object3D, name: string): Pad | null {
  const mesh = model.getObjectByName(name);
  if (!(mesh instanceof THREE.Mesh)) return null;
  mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox;
  return bounds && !bounds.isEmpty() ? {mesh,at:bounds.getCenter(new THREE.Vector3())} : null;
}

export function rightGrip(model: THREE.Object3D): Grip | null {
  const torso = model.getObjectByName("Torso");
  const shoulder = model.getObjectByName("ArmR");
  const elbow = model.getObjectByName("ElbowR");
  const wrist = model.getObjectByName("WristR");
  const finger = pad(model,"Finger_elastomer_contact_pad004");
  const thumb = pad(model,"Thumb_black_contact_shoe001");
  return torso instanceof THREE.Bone && shoulder instanceof THREE.Bone && elbow instanceof THREE.Bone &&
    wrist instanceof THREE.Bone && finger && thumb
    ? {torso,shoulder,elbow,wrist,finger,thumb} : null;
}

function midpoint({finger,thumb}: Grip) {
  return finger.mesh.localToWorld(finger.at.clone()).lerp(thumb.mesh.localToWorld(thumb.at.clone()),.5);
}

function mugOffset(actor: THREE.Object3D) {
  return new THREE.Vector3(0,0,.065).applyQuaternion(actor.quaternion).add(new THREE.Vector3(0,-.090,0));
}

export function mugBase(actor: THREE.Object3D, grip: Grip) {
  return midpoint(grip).add(mugOffset(actor));
}

function aim(bone: THREE.Bone, axis: THREE.Vector3, target: THREE.Vector3) {
  const parent = bone.parent;
  if (!parent) return;
  const from = axis.clone().applyQuaternion(bone.quaternion).normalize();
  const to = parent.worldToLocal(target).sub(bone.position).normalize();
  bone.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(from,to)).normalize();
}

function worldAxes(head: THREE.Object3D) {
  const origin = head.getWorldPosition(new THREE.Vector3());
  return {
    forward:head.localToWorld(new THREE.Vector3(0,0,1)).sub(origin),
    up:head.localToWorld(new THREE.Vector3(0,1,0)).sub(origin),
  };
}

function keepGaze(head: THREE.Object3D, before: ReturnType<typeof worldAxes>) {
  const parent = head.parent;
  if (!parent) return;
  const origin = head.getWorldPosition(new THREE.Vector3());
  const local = (direction: THREE.Vector3) => parent.worldToLocal(origin.clone().add(direction)).sub(head.position);
  const forward = local(before.forward).normalize();
  const right = local(before.up).cross(forward).normalize();
  const up = forward.clone().cross(right);
  head.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right,up,forward)).normalize();
}

export function reachMug(actor: THREE.Object3D, grip: Grip, reach: CupReach, head: THREE.Object3D | null) {
  const {torso,shoulder,elbow,wrist} = grip;
  const restored = [torso,shoulder,elbow,wrist, ...(head ? [head] : [])].map(bone => [bone,bone.quaternion.clone()] as const);
  const headBefore = head && worldAxes(head);
  const tip = midpoint(grip);
  const tipAxis = wrist.worldToLocal(tip.clone());
  const carryBase = new THREE.Vector3(-.17,.84,.32);
  const carryDirection = new THREE.Vector3(0,-.55,1).normalize();
  const base = reach.kind === "surface" && reach.from === "idle"
    ? actor.worldToLocal(mugBase(actor,grip))
    : carryBase;
  const animatedWrist = actor.worldToLocal(wrist.getWorldPosition(new THREE.Vector3()));
  const handDirection = reach.kind === "surface" && reach.from === "idle"
    ? actor.worldToLocal(tip).sub(animatedWrist).normalize()
    : carryDirection;
  const elbowPole = new THREE.Vector3(-.7,-1,.08);
  if (reach.kind === "surface") {
    const approach = new THREE.Vector3(...reach.at);
    const toward = approach.clone().sub(actor.getWorldPosition(new THREE.Vector3())).setY(0).normalize();
    const goal = approach.addScaledVector(toward,-reach.outside).setY(reach.height);
    base.lerp(actor.worldToLocal(goal),reach.weight);
    const insertion = reach.surface === "basin"
      ? 1 - THREE.MathUtils.smoothstep(reach.height - reach.at[1],.015,.20)
      : 0;
    const down = THREE.MathUtils.lerp(.55,2.6,insertion);
    handDirection.lerp(new THREE.Vector3(0,-down,1).normalize(),reach.weight).normalize();
    elbowPole.lerp(new THREE.Vector3(-.8,1.25,.1),insertion * reach.weight);
    const extension = 1 - THREE.MathUtils.smoothstep(reach.outside,0,.3);
    const tilt = extension * reach.weight * (reach.surface === "basin" ? .32 : .20);
    torso.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),tilt)).normalize();
  }
  const into = handDirection.multiplyScalar(tipAxis.length());
  const contact = actor.worldToLocal(actor.localToWorld(base).sub(mugOffset(actor)));
  const target = contact.clone().sub(into);
  const origin = actor.worldToLocal(shoulder.getWorldPosition(new THREE.Vector3()));
  const direction = target.clone().sub(origin);
  const upper = elbow.position.length();
  const lower = wrist.position.length();
  const distance = THREE.MathUtils.clamp(direction.length(),Math.abs(upper-lower)+1e-4,upper+lower-1e-4);
  direction.normalize();
  const authored = actor.worldToLocal(elbow.getWorldPosition(new THREE.Vector3())).sub(origin);
  const bend = authored.addScaledVector(direction,-authored.dot(direction)).normalize();
  elbowPole.addScaledVector(direction,-elbowPole.dot(direction)).normalize();
  const elbowWeight = reach.kind === "surface" && reach.from === "idle" ? reach.weight : 1;
  bend.applyQuaternion(new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(bend,elbowPole),elbowWeight));
  const along = (upper**2 + distance**2 - lower**2)/(2*distance);
  const joint = origin.clone().addScaledVector(direction,along).addScaledVector(bend,Math.sqrt(Math.max(0,upper**2-along**2)));
  aim(shoulder,elbow.position,actor.localToWorld(joint));
  aim(elbow,wrist.position,actor.localToWorld(origin.addScaledVector(direction,distance)));
  const wristInActor = actor.worldToLocal(wrist.getWorldPosition(new THREE.Vector3()));
  aim(wrist,tipAxis,actor.localToWorld(wristInActor.add(into)));
  if (head && headBefore) keepGaze(head,headBefore);
  return restored;
}

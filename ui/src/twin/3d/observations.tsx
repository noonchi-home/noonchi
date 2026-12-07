import { useLayoutEffect, useMemo, useRef } from "react";
import { color } from "../../../../src/design/tokens";
import * as THREE from "three";
import { Status, StatusLabel } from "../../components/ui/status";
import type { TwinEngine } from "./engine";

export interface TwinEvidence {
  cup?: { id: string; surface: "top" | "basin" } | null;
  person?: readonly [number, number] | null;
  resident?: Landmark | null;
  residentRoomLabel?: string | null;
  grip?: boolean | null;
}

type Position = readonly [number, number, number];

type Landmark = { id: string; posture: "seated" | "standing"; label: string; floor?: readonly [number, number] | null };

function residentPlacement(engine: TwinEngine, landmark: Landmark | null | undefined, measured: readonly [number,number] | null) {
  const node = landmark && engine.find(landmark.id);
  const front = new THREE.Vector3(0,0,1);
  if (node) front.applyQuaternion(node.getWorldQuaternion(new THREE.Quaternion()));
  const heading = Math.atan2(front.x,front.z);
  const seated = landmark?.posture === "seated";
  const seat = seated && node ? engine.anchor(landmark.id,"seat") : null;
  if (measured) return {at:[measured[0], seated ? seat?.[1] ?? .44 : 0, measured[1]] as Position, heading};
  if (!landmark || !node) return null;
  if (seated) return seat ? {at:seat,heading} : null;
  if (landmark.floor) return {at:[landmark.floor[0],0,landmark.floor[1]] as Position,heading:heading+Math.PI};
  const bounds = new THREE.Box3().setFromObject(node);
  if (bounds.isEmpty()) return null;
  const center = bounds.getCenter(new THREE.Vector3()), size = bounds.getSize(new THREE.Vector3());
  const offset = (Math.abs(front.x)*size.x + Math.abs(front.z)*size.z)/2 + .24;
  center.addScaledVector(front,offset);
  return {at:[center.x,bounds.min.y,center.z] as Position,heading:heading+Math.PI};
}

// Local coordinates describe an anonymous adult symbol. The seat or floor contact is its origin.
function makeResident(seated: boolean) {
  const group = new THREE.Group();
  const surface = new THREE.SphereGeometry(1,18,14);
  const cloth = new THREE.MeshStandardMaterial({color:color["mask-person"],roughness:.92});
  const dark = new THREE.MeshStandardMaterial({color:color["ink-2"],roughness:.95});
  const skin = new THREE.MeshStandardMaterial({color:color.cream,roughness:.9});
  const part = (mat: THREE.Material, x:number,y:number,z:number, w:number,h:number,d:number) => {
    const mesh = new THREE.Mesh(surface,mat);
    mesh.position.set(x,y,z);
    mesh.scale.set(w,h,d);
    group.add(mesh);
    return mesh;
  };
  const up = new THREE.Vector3(0,1,0);
  const limb = (mat:THREE.Material, a:Position, b:Position, radius:number) => {
    const direction = new THREE.Vector3(b[0]-a[0],b[1]-a[1],b[2]-a[2]);
    const mesh = part(mat,(a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2,radius,direction.length()/2+radius*.6,radius);
    mesh.quaternion.setFromUnitVectors(up,direction.normalize());
  };
  const hips = seated ? .10 : .88;
  part(dark,0,hips,0,.174,.115,.13);
  part(cloth,0,hips+.25,-.015,.207,.28,.132);
  part(skin,0,hips+.61,-.01,.109,.139,.107);
  part(skin,0,hips+.46,-.01,.068,.083,.068);
  for (const side of [-1,1]) {
    const knee:Position = [side*.108,seated ? hips-.02 : .48,seated ? .34 : .035];
    const ankle:Position = [side*.112,seated ? -.35 : .107,seated ? .36 : 0];
    limb(dark,[side*.09,hips,.005],knee,.094);
    limb(dark,knee,ankle,.069);
    part(dark,ankle[0],ankle[1]-.055,ankle[2]+.059,.072,.051,.127);
    const elbow:Position = [side*.228,hips+.17,seated ? .08 : .01];
    const wrist:Position = [side*(seated ? .145 : .231),hips+(seated ? .108 : -.055),seated ? .255 : .034];
    limb(cloth,[side*.154,hips+.393,-.015],elbow,.068);
    limb(cloth,elbow,wrist,.053);
    part(skin,...wrist,.049,.061,.045);
  }
  return {group,dispose:()=>{surface.dispose();cloth.dispose();dark.dispose();skin.dispose();}};
}

function Resident({engine, at, heading, measured, seated}: {engine:TwinEngine; at:Position; heading:number; measured:boolean; seated:boolean}) {
  const ref = useRef<THREE.Group | null>(null);
  useLayoutEffect(() => {
    const {group,dispose} = makeResident(seated);
    ref.current = group;
    engine.scene.add(group);
    return () => { group.removeFromParent(); dispose(); ref.current=null; engine.requestRender(); };
  },[engine,seated]);
  const [x,y,z] = at;
  useLayoutEffect(() => {
    if (!ref.current) return;
    ref.current.name = measured ? "거주자 · 관찰 위치" : "거주자 · 추정 위치";
    ref.current.position.set(x,y,z);
    ref.current.rotation.y = heading;
    engine.requestRender();
  },[engine,seated,x,y,z,heading,measured]);
  return null;
}

function Label({ engine, label, position }: { engine: TwinEngine; label: string; position: Position }) {
  const chip = useRef<HTMLDivElement>(null);
  const marker = useRef<THREE.Sprite | null>(null);
  useLayoutEffect(() => {
    const element = chip.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const width = Math.max(1, element.offsetWidth), height = Math.max(1, element.offsetHeight);
    const canvas = document.createElement("canvas");
    const density = Math.max(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width * density);
    canvas.height = Math.ceil(height * density);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(density, density);
      ctx.fillStyle = style.borderTopColor;
      ctx.fillRect(0, 0, width, height);
      const border = parseFloat(style.borderTopWidth) || 0;
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(border, border, width - border * 2, height - border * 2);
      ctx.fillStyle = style.color;
      ctx.font = [style.fontWeight, style.fontSize, style.fontFamily].join(" ");
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText(label, width / 2, height / 2);
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({ map, transparent: true, depthTest: true, depthWrite: false, toneMapped: false });
    const sprite = new THREE.Sprite(material);
    sprite.name = label;
    sprite.center.set(.5, 0);
    sprite.scale.set(.10 * width / height, .10, 1);
    marker.current = sprite;
    engine.scene.add(sprite);
    return () => {
      sprite.removeFromParent();
      material.dispose();
      map.dispose();
      marker.current = null;
      engine.requestRender();
    };
  }, [engine, label]);
  const [x, y, z] = position;
  useLayoutEffect(() => {
    marker.current?.position.set(x, y, z);
    engine.requestRender();
  }, [engine, label, x, y, z]);
  return <Status ref={chip} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0">
    <StatusLabel>{label}</StatusLabel>
  </Status>;
}

export function SurfaceObservations({ engine, evidence }: { engine: TwinEngine; evidence?: TwinEvidence | null }) {
  const cup = evidence?.grip ? null : evidence?.cup;
  const surface = cup && engine.anchor(cup.id, cup.surface);
  const person = evidence?.person?.every(Number.isFinite) ? evidence.person : null;
  const landmark = evidence?.resident;
  const placement = useMemo(() => residentPlacement(engine,landmark,person),
    [engine,landmark?.id,landmark?.posture,landmark?.floor?.[0],landmark?.floor?.[1],person?.[0],person?.[1]]);
  const posture = landmark?.posture === "seated" ? "앉음" : "서 있음";
  const detail = landmark ? `${landmark.label} · ${posture}` : null;
  const status = person ? `사람 · ${detail ?? "자세 미확인"} · 측정 위치` : placement && detail ? `사람 · ${detail} · 위치 추정`
    : evidence?.residentRoomLabel ? `사람 · ${evidence.residentRoomLabel} 관찰 · 세부 위치 미확인` : null;
  return <>
    {cup && surface && <Label engine={engine} label={cup.surface === "top" ? "컵 · 식탁" : "컵 · 싱크대"} position={surface}/>}
    {placement && <Resident engine={engine} {...placement} measured={!!person} seated={landmark?.posture === "seated"}/>}
    {status && <Status className="pointer-events-none absolute right-2 bottom-2 z-10"><StatusLabel>{status}</StatusLabel></Status>}
  </>;
}

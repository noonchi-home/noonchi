import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { Status, StatusLabel } from "../../components/ui/status";
import type { TwinEngine } from "./engine";
import { residentPlacement, type ResidentLandmark, type ResidentPlacement } from "./resident";

export interface TwinEvidence {
  cup?: { id: string; surface: "top" | "basin" } | null;
  person?: readonly [number, number] | null;
  resident?: ResidentLandmark | null;
  residentRoomLabel?: string | null;
  grip?: boolean | null;
}

type Position = readonly [number, number, number];

function Resident({engine, placement, animate, continuity}: {
  engine: TwinEngine; placement: ResidentPlacement; animate: boolean; continuity: number;
}) {
  const previous = useRef(continuity);
  useLayoutEffect(() => {
    engine.setResident(placement, animate && previous.current === continuity);
    previous.current = continuity;
  }, [engine, placement, animate, continuity]);
  useLayoutEffect(() => () => engine.setResident(null, false), [engine]);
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

export function SurfaceObservations({ engine, evidence, animateResident = true, residentContinuity = 0 }: {
  engine: TwinEngine; evidence?: TwinEvidence | null; animateResident?: boolean; residentContinuity?: number;
}) {
  const cup = evidence?.grip ? null : evidence?.cup;
  const surface = cup && engine.anchor(cup.id, cup.surface);
  const person = evidence?.person?.every(Number.isFinite) ? evidence.person : null;
  const landmark = evidence?.resident;
  const placement = useMemo(() => residentPlacement(engine,landmark,person),
    [engine,landmark?.id,landmark?.posture,landmark?.floor?.[0],landmark?.floor?.[1],person?.[0],person?.[1]]);
  const posture = landmark?.posture === "seated" ? "앉음" : "서 있음";
  const detail = landmark && placement?.kind !== "located" ? `${landmark.label} · ${posture}` : null;
  const status = person && placement?.kind !== "seated" ? `사람 · ${detail ?? "자세 미확인"} · 측정 위치`
    : placement && detail ? `사람 · ${detail} · 위치 추정`
    : evidence?.residentRoomLabel ? `사람 · ${evidence.residentRoomLabel} 관찰 · 세부 위치 미확인` : null;
  return <>
    {cup && surface && <Label engine={engine} label={cup.surface === "top" ? "컵 · 식탁" : "컵 · 싱크대"} position={surface}/>}
    {placement && <Resident engine={engine} placement={placement} animate={animateResident} continuity={residentContinuity}/>}
    {status && <Status className="pointer-events-none absolute right-2 bottom-2 z-10"><StatusLabel>{status}</StatusLabel></Status>}
  </>;
}

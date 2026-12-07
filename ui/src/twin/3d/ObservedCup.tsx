import { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { SceneRelation } from "../../../../src/contract/observe";
import { color } from "../../../../src/design/tokens";
import type { TwinEngine } from "./engine";
import type { CupGrip } from "./cup-placement";

type Position = readonly [number, number, number];
export type TwinCup = {
  subject: string;
  id: string;
  support: "dining_table" | "sink_counter";
  surface: "top" | "basin";
  capturedAt: number | null;
  offsetMs?: number;
  fact: { kind: "relation"; relation: SceneRelation } | { kind: "place"; subject: string; value: "on_table" | "in_sink" | "on_counter" };
};

function makeMug() {
  const profile = [[0,0],[.032,0],[.036,.004],[.041,.087],[.044,.092],[.043,.096],
    [.038,.096],[.036,.092],[.031,.016],[.027,.012],[0,.012]];
  const body = new THREE.LatheGeometry(profile.map(([radius, height]) => new THREE.Vector2(radius,height)),32);
  const handle = new THREE.TorusGeometry(.027,.006,10,24);
  const glaze = new THREE.MeshStandardMaterial({color:color.brand,roughness:.36});
  const mug = new THREE.Group();
  const loop = new THREE.Mesh(handle,glaze);
  loop.position.set(.04,.052,0);
  loop.scale.x = .78;
  mug.add(new THREE.Mesh(body,glaze),loop);
  return {mug,dispose:() => {body.dispose();handle.dispose();glaze.dispose();}};
}

type CupPosition = {at:Position; grip?:never} | {at?:never; grip:CupGrip};

export function CupModel({engine, subject, at, grip}: {engine: TwinEngine; subject: string} & CupPosition) {
  const group = useRef<THREE.Group | null>(null);
  useLayoutEffect(() => {
    const {mug,dispose} = makeMug();
    mug.name = subject;
    group.current = mug;
    engine.scene.add(mug);
    return () => {
      group.current = null;
      mug.removeFromParent();
      dispose();
      engine.requestRender();
    };
  },[engine,subject]);
  const [x,y,z] = at ?? [];
  const holder = grip?.holder;
  const lift = grip?.holder === "resident" ? grip.lift : undefined;
  useLayoutEffect(() => {
    const mug = group.current;
    if (!mug) return;
    if (holder) {
      mug.visible = false;
      engine.setCupGrip(mug,holder === "resident" ? {holder,lift} : {holder});
      return () => engine.setCupGrip(mug,null);
    }
    if (x !== undefined && y !== undefined && z !== undefined) mug.position.set(x,y,z);
    mug.visible = true;
    engine.requestRender();
  },[engine,subject,x,y,z,holder,lift]);
  return null;
}

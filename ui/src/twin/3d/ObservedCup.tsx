import { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { SceneRelation } from "../../../../src/contract/observe";
import { color } from "../../../../src/design/tokens";
import type { TwinEngine } from "./engine";
import type { CupGrip } from "./cup-placement";
import { MUG_HANDLE_X, MUG_HANDLE_Y, MUG_RIM_HEIGHT, MUG_RIM_RADIUS } from "./mug";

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
  const profile = [[0,0],[.032,0],[.036,.004],[.041,.087],[.044,.092],[MUG_RIM_RADIUS,MUG_RIM_HEIGHT],
    [.038,MUG_RIM_HEIGHT],[.036,.092],[.031,.016],[.027,.012],[0,.012]];
  const body = new THREE.LatheGeometry(profile.map(([radius, height]) => new THREE.Vector2(radius,height)),32);
  const handle = new THREE.TorusGeometry(.027,.006,10,24);
  const glaze = new THREE.MeshStandardMaterial({color:color.brand,roughness:.36});
  const mug = new THREE.Group();
  const loop = new THREE.Mesh(handle,glaze);
  loop.position.set(MUG_HANDLE_X,MUG_HANDLE_Y,0);
  loop.scale.x = .78;
  mug.add(new THREE.Mesh(body,glaze),loop);
  return {mug,dispose:() => {body.dispose();handle.dispose();glaze.dispose();}};
}

type CupPosition = {at:Position; yaw?:number; grip?:never} | {at?:never; yaw?:never; grip:CupGrip};

export function CupModel({engine, subject, at, yaw = 0, grip}: {engine: TwinEngine; subject: string} & CupPosition) {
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
  useLayoutEffect(() => {
    const mug = group.current;
    if (!mug) return;
    if (holder) {
      mug.visible = false;
      engine.setCupGrip(mug,{holder});
      return () => engine.setCupGrip(mug,null);
    }
    if (x !== undefined && y !== undefined && z !== undefined) mug.position.set(x,y,z);
    mug.rotation.set(0,yaw,0);
    mug.visible = true;
    engine.requestRender();
  },[engine,subject,x,y,z,holder,yaw]);
  return null;
}

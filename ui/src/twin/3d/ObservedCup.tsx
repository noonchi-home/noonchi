import { Coffee, ZoomIn, ZoomOut } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { SceneRelation } from "../../../../src/contract/observe";
import { color } from "../../../../src/design/tokens";
import { STATES } from "../../../../src/world/vocab";
import { Button } from "../../components/ui/button";
import { Status, StatusLabel } from "../../components/ui/status";
import type { TwinEngine } from "./engine";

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

export function CupModel({engine, subject, at}: {engine: TwinEngine; subject: string; at: Position}) {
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
  const [x,y,z] = at;
  useLayoutEffect(() => {
    group.current?.position.set(x,y,z);
    engine.requestRender();
  },[engine,subject,x,y,z]);
  return null;
}

const time = new Intl.DateTimeFormat("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});

function clipTime(ms: number) {
  const minutes = String(Math.floor(ms / 60_000)).padStart(2,"0");
  const seconds = (Math.floor(ms % 60_000 / 100) / 10).toFixed(1).padStart(4,"0");
  return `${minutes}:${seconds}`;
}

export function CupDetail({engine, cup, at}: {engine: TwinEngine; cup: TwinCup; at: Position}) {
  const [open, setOpen] = useState(true);
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [x,y,z] = at;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!open || !element) return;
    const canvas = engine.renderer.domElement;
    const camera = new THREE.PerspectiveCamera(30,1,.03,8);
    camera.position.set(x-.16,y+.54,z+.50);
    camera.lookAt(x,y-.026,z);
    const update = () => {
      const bounds = element.getBoundingClientRect();
      const outer = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !outer.width || !outer.height) return;
      camera.aspect = bounds.width / bounds.height;
      camera.updateProjectionMatrix();
      engine.setDetailView({camera, left:bounds.left-outer.left,top:bounds.top-outer.top,width:bounds.width,height:bounds.height});
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(canvas);
    observer?.observe(element);
    return () => {observer?.disconnect();engine.setDetailView(null);};
  },[engine,open,x,y,z]);

  const {fact} = cup;
  const factText = fact.kind === "relation" ? [fact.relation.subject,fact.relation.relation,fact.relation.object].join(" · ")
    : [fact.subject,fact.value].join(" · ");
  const label = cup.support === "dining_table" ? STATES.on_table.label : cup.surface === "basin" ? STATES.in_sink.label : "싱크대 상판";
  const number = /^cup_(\d+)$/.exec(cup.subject)?.[1];
  const subject = number ? `컵 ${number}` : "컵";
  const captured = cup.capturedAt === null ? null : new Date(cup.capturedAt);
  const capturedTime = captured && Number.isFinite(captured.getTime()) ? captured : null;
  const action = open ? "컵 확대 닫기" : "컵 확대 보기";
  return <aside aria-label="컵 관찰" className="absolute top-3 left-3 z-20 w-[clamp(156px,30%,220px)]">
    <div className={open ? "border border-line" : "w-fit border border-line"}>
      <div className="flex items-center justify-between gap-1 bg-paper px-1.5 py-1">
        <Status variant="brand" title={factText} className="px-1.5">
          <Coffee aria-hidden="true" className="size-3.5"/><StatusLabel>{subject} · {label}</StatusLabel>
        </Status>
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={action} title={action}
          aria-controls={id} aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {open ? <ZoomOut aria-hidden="true" className="size-4"/> : <ZoomIn aria-hidden="true" className="size-4"/>}
        </Button>
      </div>
      <div id={id} hidden={!open}>
        {open && <div ref={viewport} role="img" aria-label={`${subject} 확대 · ${label}`} className="pointer-events-none aspect-video"/>}
        <div className="border-t border-line bg-paper px-2 py-1.5">
          <Status size="legend" className="max-w-full whitespace-normal">
            <StatusLabel className="flex flex-wrap gap-x-2 gap-y-1">
              <span>표면 내 대표 위치</span>
              {cup.offsetMs !== undefined ? <span title={capturedTime?.toLocaleString("ko-KR")} className="tabular-nums">영상 {clipTime(cup.offsetMs)}</span>
              : capturedTime && <time dateTime={capturedTime.toISOString()} title={capturedTime.toLocaleString("ko-KR")} className="tabular-nums">
                촬영 {time.format(capturedTime)}
              </time>}
            </StatusLabel>
          </Status>
        </div>
      </div>
    </div>
  </aside>;
}

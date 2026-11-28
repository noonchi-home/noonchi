import { useEffect, useRef, useState } from "react";
import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item, ItemContent, ItemTitle } from "../components/ui/item";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { Status } from "../components/ui/status";
import { api } from "../lib/api";
import { lastWhere, recordingAt } from "./manual-timeline";
import type { useManualSession } from "./use-manual-session";
import { WORDS } from "./words";
import { FsmPane } from "./FsmPane";
import type { PaneEdge } from "./reflection";
import type { HomeIndex } from "./home";

const W = WORDS.manual;
const groups = [["phone","devices"], ["perception","world"], ["brain","goal"], ["manager","act"]];
const positions = new Map(groups.flatMap((pair, row) => pair.map((name, col) =>
  [name, { x: 50 + col * 32, y: 12.5 + row * 25 }] as const)));

function NodeBus({ event }: { event?: StoredNodeDelivery }) {
  const from = positions.get(event?.from ?? "");
  const to = positions.get(event?.to ?? "");
  let wire = "";
  if (from && to && from !== to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const end = { x: from.x + dx * .76, y: from.y + dy * .76 };
    const a = Math.atan2(dy, dx);
    const tip = (angle: number) => `${end.x - 3 * Math.cos(angle)},${end.y - 3 * Math.sin(angle)}`;
    wire = `M${from.x},${from.y} L${end.x},${end.y} M${tip(a - .55)} L${end.x},${end.y} L${tip(a + .55)}`;
  }
  return <section aria-label={W.bus}><ItemTitle>{W.bus}</ItemTitle>
    <div className="relative grid gap-0">
      {wire && <LineDrawSvg path={wire} width={100} height={100} stretch tone="delivery" className="absolute inset-0 h-full w-full" />}
      {groups.map((pair, row) => <div className="relative grid h-9 grid-cols-[34%_32%_32%] items-center" key={row}>
        <span>{W.groups[row]}</span>{pair.map(node => <div key={node} className="flex justify-center">
          <Status variant={node === event?.from || node === event?.to ? "delivery" : "default"}>{node}</Status>
        </div>)}
      </div>)}
    </div>
    <p aria-live="off">{event ? `${event.from} → ${event.to} · ${event.message}` : W.noDelivery}</p>
    {event?.status && <Status>{W.stage[event.status as keyof typeof W.stage] ?? event.status}</Status>}
    {event?.power && <p>{event.device_id} · {W.power[event.power]} · {event.state_source}</p>}
  </section>;
}

function evidenceLabel(o: ManualObservation) {
  return `${o.scene} · ${W.signals[o.signal]} · ${W.source[o.evidence.medium]} · ${(o.evidence.offsetMs/1000).toFixed(2)}s`;
}

function StateDetails({ snap, graph = true }: { snap: ManualSnapshot; graph?: boolean }) {
  const edges: PaneEdge[] = snap.fsm.edges.map(e => ({
    key: JSON.stringify([e.from,e.to,e.signals]), from: e.from, to: e.to, line: "solid", tone: "current", chips: [],
  }));
  return <div className="grid gap-2">
    {graph && snap.fsm.states.length > 0 && <div className="h-96"><FsmPane names={W.states}
      pane={{step: W.personGraph, states:snap.fsm.states, edges}}/></div>}
    {snap.fsm.states.length ? <div className="flex flex-wrap gap-2">{snap.fsm.states.map(s =>
      <Status key={s} variant={s === snap.runtime.current ? "delivery" : "default"}>{W.states[s]}</Status>)}</div> : <p>{W.noLearnedActivity}</p>}
    {snap.fsm.edges.map(e => <p key={[e.from,e.to,e.signals.join("|")].join(":")}>
      {W.states[e.from]} → {W.states[e.to]} · {e.signals.map(s => W.signals[s]).join(" / ")} / {W.edgeActions[e.action]}
      {e.delayMs != null && ` · ${e.delayMs / 1000}s`}</p>)}
    {snap.entries.filter((e,i,all) => e.observation && e.runtime.current && e.runtime.current !== all[i-1]?.runtime.current).map(e =>
      <p key={e.seq}>{evidenceLabel(e.observation!)} → {W.states[e.runtime.current!]}</p>)}
  </div>;
}

function RobotDetails({ events }: { events: StoredNodeDelivery[] }) {
  const transitions = events.filter(e => e.robot_state).filter((e,i,list) => !i || e.robot_state !== list[i-1]!.robot_state);
  const states = [...new Set(["idle", ...transitions.map(e => e.robot_state!)])];
  const edges = new Map<string, PaneEdge>();
  let from = "idle";
  for (const e of transitions) {
    const to = e.robot_state!, key = from + ">" + to;
    if (from !== to) edges.set(key,{key,from,to,line:"solid",tone:"current",chips:[]});
    from = to;
  }
  return <div className="grid gap-2"><div className="h-96"><FsmPane names={{...WORDS.system.robot,idle:W.idle}}
    pane={{step:W.robotGraph,states,edges:[...edges.values()]}}/></div>
    {transitions.length ? transitions.map(e => <p key={e.id}>{new Date(e.received_ms).toLocaleTimeString()} · {e.message} · {e.step?.label ?? WORDS.system.robot[e.robot_state!]}</p>) : <p>{W.noStates}</p>}
  </div>;
}

function ReflectionDetails({ snap }: { snap: ManualSnapshot }) {
  const entry = lastWhere(snap.entries, e => !!e.reflection);
  const ref = entry?.reflection;
  const [pair, setPair] = useState<{seq: number; before: ManualSnapshot; after: ManualSnapshot} | null>(null);
  useEffect(() => {
    let active = true;
    if (entry) void Promise.all([entry.seq-1, entry.seq].map(seq => api<ManualSnapshot>("/api/manual-learning?seq=" + seq))).then(([before,after]) => {
      if (active && before.ok && after.ok && before.json?.session === snap.session && after.json?.session === snap.session) {
        setPair({seq: entry.seq, before: before.json, after: after.json});
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [entry?.seq, snap.session]);
  if (!ref) return <p>{W.noReflection}</p>;
  return <div className="grid gap-2">
    <p>{W.versions(ref.before.fsm, ref.before.policy)} → {W.versions(ref.after.fsm, ref.after.policy)}</p>
    <p>{ref.reason.join(" · ")}</p>
    {ref.before.fsm === ref.after.fsm && <p>FSM · {W.unchanged}</p>}
    {ref.before.policy === ref.after.policy && <p>{W.policy} · {W.unchanged}</p>}
    {pair?.seq === entry?.seq && pair && <div className="grid grid-cols-2 gap-2">
      {([["before",pair.before],["after",pair.after]] as const).map(([key,value]) => <div key={key}>
        <ItemTitle>{W.versions(value.versions.fsm,value.versions.policy)}</ItemTitle>
        <p>{W.policy} · {value.policy.priority.map(a => W.actions[a]).join(" → ")}</p>
        <StateDetails snap={value} graph={false}/>
      </div>)}
    </div>}
    <ItemTitle>{W.evaluatedOffline}</ItemTitle>
    {ref.comparisons.map(c => <div key={c.fsm + c.policy}>
      <p>FSM {W[c.fsm]} · {W.policy} {W[c.policy]}</p>
      <p>{[c.scores.earlyCleanup,c.scores.missedHelp,c.scores.unnecessaryMoves,c.scores.unnecessaryQuestions,c.scores.duplicates]
        .map((count,i) => W.cost[i] + " " + count).join(" · ")} · {W.unrecognizedCleanup} {c.unrecognizedPersonalCleanup}</p></div>)}
    <p>{ref.independentValidation ? W.independentlyChecked : W.generalization}</p>
    <details><summary>{W.observationLog}</summary>{snap.entries.flatMap(e => {
      const o = e.observation;
      if (!o) return [];
      const key = JSON.stringify([o.evidence.ref,o.evidence.offsetMs,o.target,o.signal]);
      if (!(ref.reviewedEvidence ?? ref.evidence).includes(key)) return [];
      return [<p key={e.seq}>{evidenceLabel(o)} {ref.evidence.includes(key) && <Status>{W.evidence}</Status>}</p>];
    })}</details>
    {!!ref.executionEntries?.length && <details><summary>{W.actualResults}</summary>{snap.entries.flatMap(e => {
      if (!e.receipt || !ref.executionEntries.includes(e.seq)) return [];
      const r = e.receipt;
      return [<p key={e.seq}>{r.planId} · {r.kind === "phone_response" ? r.choice : r.text}</p>];
    })}</details>}
  </div>;
}

export type SessionController = ReturnType<typeof useManualSession>;

export interface RecordedLayout { home: string; index: HomeIndex; tableId: string | null; sinkId: string | null; tvId: string | null }
export function RecordedHome({ session, layout }: { session: SessionController; layout?: RecordedLayout }) {
  const r = session.shown?.runtime;
  if (!r) return <p>{W.loading}</p>;
  const index = layout?.home === session.shown?.home ? layout?.index : undefined;
  const rooms = index?.rooms ?? [];
  const all = rooms.flatMap(room => room.polygon);
  const xs = all.map(p => p[0]), zs = all.map(p => p[1]);
  const left = Math.min(...xs), top = Math.min(...zs);
  const size = Math.max(Math.max(...xs)-left, Math.max(...zs)-top,1);
  const mapPoint = ([x,z]: readonly number[]) => [8+84*(x!-left)/size, 8+84*(z!-top)/size];
  const anchor = (id: string | null | undefined, name: string) => {
    const object = id && index?.objects.get(id);
    if (!object) return null;
    const [x,y] = mapPoint(object.position);
    return <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{left:x+"%",top:y+"%"}}><Status>{name}</Status></div>;
  };
  const place = lastWhere(session.shown?.entries ?? [], e => e.observation?.target === r.cup?.id
    && ["cup_on_table","cup_in_sink","cup_carried_by_resident","cup_missing_on_return"].includes(e.observation?.signal ?? ""))?.observation?.signal;
  return <div className="flex h-full flex-col p-3" aria-label={W.twin}>
    {!!all.length && <div className="relative mx-auto aspect-square min-h-0 max-w-full flex-1">
      {rooms.map(room => <LineDrawSvg key={room.id} width={100} height={100} stretch tone="routeAheadEdge" strokeWidth={1}
        className="absolute inset-0 h-full w-full" path={room.polygon.map((p,i)=>(i?"L":"M")+mapPoint(p).join(",")).join(" ")+" Z"}/>)}
      {r.tv && anchor(index?.objects.has(r.tv.id) ? r.tv.id : layout?.tvId, "TV · "+W.power[r.tv.power])}
      {place === "cup_on_table" && anchor(layout?.tableId,W.signals.cup_on_table)}
      {place === "cup_in_sink" && anchor(layout?.sinkId,W.signals.cup_in_sink)}
    </div>}
    <div className="flex flex-wrap gap-2">
    {r.current && <Status>{W.states[r.current]}</Status>}
    {r.tv && <Status>TV · {W.power[r.tv.power]}</Status>}
    {r.cup && <Status>{r.cup.id} · {W.contents[r.cup.contents]}</Status>}
    </div></div>;
}

export function ManualFilm({ session }: { session:Pick<SessionController,"point"|"latest"|"playing"|"seekKey"> }) {
  const video = useRef<HTMLVideoElement>(null);
  const previous = useRef<{url:string;seconds:number;point:string|null;segment?:string} | null>(null);
  const clip = session.seekKey === session.point.key && session.latest
    ? recordingAt(session.latest,session.point) : session.point.playback;
  useEffect(() => {
    const el = video.current;
    if (!el || !clip) { previous.current=null; return; }
    const sync = () => {
      const old=previous.current;
      const seek = !old || old.url !== clip.url || old.segment !== session.point.segment || (session.seekKey !== null && old.point !== session.seekKey)
        || (session.playing && old.seconds !== clip.seconds && (old.seconds > clip.seconds || el.currentTime < clip.seconds-.25));
      if (seek) el.currentTime=clip.seconds;
      if (session.playing) { el.playbackRate=1; if (el.paused) void el.play().catch(() => {}); }
      else el.pause();
      previous.current={...clip,point:session.seekKey,segment:session.point.segment};
    };
    if (el.readyState >= 1) sync(); else el.addEventListener("loadedmetadata", sync, {once:true});
    return () => el.removeEventListener("loadedmetadata", sync);
  }, [clip?.url, clip?.seconds, session.playing, session.seekKey, session.point.segment]);
  return clip ? <video ref={video} aria-label={W.replayVideo} src={clip.url} muted playsInline className="h-full w-full object-contain" /> : <p>{W.noVideo}</p>;
}

export function ManualSessionPane({ session }: { session: SessionController }) {
  const [dialog, setDialog] = useState<"person"|"robot"|"details"|null>(null);
  const s = session.shown;
  const deliveries = session.stateDeliveries;
  const robot = lastWhere(deliveries, e => e.robot_state !== undefined);
  const goal = lastWhere(deliveries, e => e.goal !== undefined)?.goal;
  const latestReceipt = s && lastWhere(s.entries, e => !!e.receipt)?.receipt;
  const terminal = latestReceipt?.kind === "execution" && (latestReceipt.state === "done" || latestReceipt.state === "failed");
  const command = lastWhere(deliveries, e => e.topic === "/act/phone_changes" && !!e.step_id && e.task_id === (robot?.step?.plan_id ?? latestReceipt?.planId));
  const raw = s && lastWhere(s.entries, e => !!e.observation)?.observation;
  const decision = s?.runtime.decision;
  const robotState = robot?.robot_state ? WORDS.system.robot[robot.robot_state] : s?.seq === 0 ? W.idle : W.waitingRobot;
  return <div className="grid h-full content-start gap-3 overflow-y-auto p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><ItemTitle>{raw?.scene ?? W.start}</ItemTitle>{s && <p>{W.versions(s.versions.fsm,s.versions.policy)}</p>}</div>
      <Button size="sm" disabled={!s || !session.live || session.sending} onClick={session.reflect}>{W.reflect}</Button>
    </div>
    {session.error && <p role="alert">{session.error}</p>}
    <div className="grid grid-cols-2 gap-2">{(["person","robot"] as const).map(kind =>
      <Button key={kind} variant="outline" className="h-auto flex-col" onClick={() => setDialog(kind)} disabled={!s}>
        <span>{W[kind]}</span><span>{kind === "robot" ? robotState : s?.runtime.current ? W.states[s.runtime.current] : s ? W.noLearnedActivity : W.loading}</span>
      </Button>)}</div>
    <NodeBus event={lastWhere(session.through, e => positions.has(e.from) && positions.has(e.to))} />
    <Item variant="outline" size="decision" aria-label={W.decision}><ItemContent className="grid gap-1"><span>{W.decision}</span><ItemTitle>{decision ? W.actions[decision.action] : W.idle}</ItemTitle>
      {decision && <p>{decision.reason}</p>}{raw && <p>{evidenceLabel(raw)}</p>}
      {s?.runtime.timer && <p>{W.timer} · {new Date(s.runtime.timer.dueMs).toLocaleTimeString()}</p>}</ItemContent></Item>
    <section><ItemTitle>{W.task}</ItemTitle>
      {goal && <p>{W.taskGoal} · {goal.action} <Status>{WORDS.system.goal[goal.status]}</Status></p>}
      {!goal && !robot?.step && !latestReceipt && <p>{s?.runtime.cup?.left && !s.runtime.cup.sent ? W.beforeMove : W.noTask}</p>}
      {!terminal && robot?.step && <p>{W.taskStep} · {robot.step.number} · {robot.step.label}</p>}
      {!terminal && command && <p>{command.message}</p>}
      {latestReceipt?.kind === "execution" && <p><Status>{W.execution[latestReceipt.state]}</Status> {latestReceipt.text}</p>}
      {latestReceipt?.kind === "phone_response" && <p>{W.response} · {latestReceipt.choice}</p>}
    </section>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={!session.index} onClick={() => session.seek(session.index-1)}>{W.previous}</Button>
      <Button size="sm" disabled={session.count < 2} onClick={session.toggle}>{session.playing ? W.pause : W.play}</Button>
      <Button size="sm" variant="outline" disabled={session.index+1 >= session.count} onClick={() => session.seek(session.index+1)}>{W.next}</Button>
      {!session.live && <Button size="sm" variant="ghost" onClick={session.goLive}>{W.live}</Button>}
      <Button size="sm" variant="ghost" onClick={() => setDialog("details")}>{W.details}</Button>
    </div>
    <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}><DialogContent className="max-h-[80vh] overflow-y-auto">
      <DialogTitle>{dialog && W[dialog]}</DialogTitle>
      {s && (dialog === "person" ? <StateDetails snap={s}/> : dialog === "details" ? <ReflectionDetails snap={s}/> :
        <RobotDetails events={deliveries}/>)}
    </DialogContent></Dialog>
  </div>;
}

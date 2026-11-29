import { useEffect, useRef, useState } from "react";
import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { VisionPhoneLine } from "../components/phone-top-line";
import { DecisionCard, NodeBus, SpaceState, StatePair } from "./MonitorPane";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { Status } from "../components/ui/status";
import { filmClock, lastWhere } from "./manual-timeline";
import type { useManualSession } from "./use-manual-session";
import { WORDS } from "./words";
import { FsmPane } from "./FsmPane";
import type { PaneEdge } from "./reflection";

const W = WORDS.manual;
function signalLabel(o: ManualObservation) {
  return o.signal === "cup_carried" && o.actor !== "performer" ? W.actors[o.actor] + " · " + W.signals[o.signal] : W.signals[o.signal];
}

function StateDetails({ snap }: { snap: ManualSnapshot }) {
  const edges: PaneEdge[] = snap.fsm.edges.map(e => ({
    key: JSON.stringify([e.from,e.to,e.signals]), from: e.from, to: e.to, line: "solid", tone: "current", chips: [],
  }));
  return <div className="grid gap-2">
    {snap.fsm.states.length > 0 && <div className="h-96"><FsmPane names={W.states}
      pane={{step: W.personGraph, states:snap.fsm.states, edges}}/></div>}
    {snap.fsm.states.length ? <div className="flex flex-wrap gap-2">{snap.fsm.states.map(s =>
      <Status key={s} variant={s === snap.runtime.current ? "delivery" : "default"}>{W.states[s]}</Status>)}</div> : <p>{W.noLearnedActivity}</p>}
    {snap.fsm.edges.map(e => <p key={[e.from,e.to,e.signals.join("|")].join(":")}>
      {W.states[e.from]} → {W.states[e.to]} · {e.signals.map(s => W.signals[s]).join(" / ")} / {W.edgeActions[e.action]}
      {e.delayMs != null && ` · ${e.delayMs / 1000}s`}</p>)}
    {snap.entries.filter((e,i,all) => e.observation && e.runtime.current && e.runtime.current !== all[i-1]?.runtime.current).map(e =>
      <p key={e.seq}>{signalLabel(e.observation!)} → {W.states[e.runtime.current!]}</p>)}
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

export type SessionController = ReturnType<typeof useManualSession>;

export function ManualFilm({ session }: { session:Pick<SessionController,"point"|"latest"|"playing"|"seekKey"> & Partial<Pick<SessionController,"videoClock"|"phoneCommand">> }) {
  const localVideo = useRef<HTMLVideoElement>(null);
  const video = session.videoClock ?? localVideo;
  const previous = useRef<{url:string;seconds:number;point:string|null;segment?:string} | null>(null);
  const clip = filmClock(session);
  useEffect(() => {
    const el = video.current;
    if (!el || !clip) { previous.current=null; return; }
    const sync = () => {
      const old=previous.current;
      const seek = !old || old.url !== clip.url || old.segment !== session.point.segment || (session.seekKey !== null && old.point !== session.seekKey)
        || (old.point !== null && session.seekKey === null && old.seconds !== clip.seconds);
      if (seek) el.currentTime=clip.seconds;
      if (session.playing) { el.playbackRate=1; if (el.paused) void el.play().catch(() => {}); }
      else el.pause();
      previous.current={...clip,point:session.seekKey,segment:session.point.segment};
    };
    if (el.readyState >= 1) sync(); else el.addEventListener("loadedmetadata", sync, {once:true});
    return () => el.removeEventListener("loadedmetadata", sync);
  }, [clip?.url, clip?.seconds, session.playing, session.seekKey, session.point.segment]);
  return clip ? <div className="relative size-full overflow-hidden">
    <video ref={video} aria-label={W.replayVideo} src={clip.url} muted playsInline className="h-full w-full object-contain" />
    {session.phoneCommand && <VisionPhoneLine text={session.phoneCommand} />}
  </div> : <p>{W.noVideo}</p>;
}

export function ManualSessionPane({ session }: { session: SessionController }) {
  const [dialog, setDialog] = useState<"person" | "robot" | null>(null);
  const snapshot = session.shown;
  const robot = lastWhere(session.stateDeliveries, e => e.robot_state !== undefined)?.robot_state;
  const observation = snapshot && lastWhere(snapshot.entries, e => !!e.observation)?.observation;
  const decision = snapshot?.runtime.decision;
  const facts: [string, string][] = [];
  if (decision?.reason) facts.push([W.decisionBasis, decision.reason]);
  if (observation) facts.push([W.observation, signalLabel(observation)]);
  const personState = snapshot?.runtime.current ? W.states[snapshot.runtime.current] : W.waitingPerson;
  const robotState = robot ? WORDS.system.robot[robot] : snapshot?.seq === 0 ? W.idle : W.waitingRobot;
  return <div data-system-state className="grid h-full content-start gap-3 overflow-y-auto px-[clamp(12px,3%,24px)] pt-5 pb-4">
    {snapshot && session.live && <Button className="justify-self-end" variant="outline" size="sm"
      disabled={session.sending} onClick={session.reflect}>{W.reflect}</Button>}
    {session.error && <p role="alert">{session.error}</p>}
    <StatePair person={personState} robot={robotState} onOpen={snapshot ? setDialog : undefined} />
    {session.space && <SpaceState entities={session.space.entities} />}
    <NodeBus events={session.through} />
    <DecisionCard action={decision ? W.actions[decision.action] : W.idle} facts={facts} />
    <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogTitle>{dialog && W[dialog]}</DialogTitle>
        {snapshot && (dialog === "person" ? <StateDetails snap={snapshot}/> : <RobotDetails events={session.stateDeliveries}/>)}
      </DialogContent>
    </Dialog>
  </div>;
}

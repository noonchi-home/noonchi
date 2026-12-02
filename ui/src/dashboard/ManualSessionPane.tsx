import { useEffect, useMemo, useRef, useState } from "react";
import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { VisionPhoneLine } from "../components/phone-top-line";
import { DecisionCard, NodeBus, StatePair } from "./MonitorPane";
import { SessionAgentTrace } from "./SessionAgentTrace";
import type { TraceRow } from "../../../src/contract/trace";
import { latestTvResult } from "./observed-tv-result";
import { decisionDialogue } from "./decision-dialogue";
import { MonitorMascot } from "./MonitorMascot";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { Status } from "../components/ui/status";
import { filmClock, lastWhere, observedPersonState, personChange } from "./manual-timeline";
import { sceneGraphRows } from "./scene-graph";
import { SceneGraphCard } from "./SceneGraphCard";
import { clipObservation, runningDecision } from "./monitor-view";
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
  if (!transitions.length) return <p>{W.noStates}</p>;
  const states = [...new Set(transitions.map(e => e.robot_state!))];
  const edges = new Map<string, PaneEdge>();
  for (let i=1; i<transitions.length; i++) {
    const from=transitions[i-1]!.robot_state!, to=transitions[i]!.robot_state!, key=from + ">" + to;
    edges.set(key,{key,from,to,line:"solid",tone:"current",chips:[]});
  }
  return <div className="grid gap-2"><div className="h-96"><FsmPane names={WORDS.system.robot}
    pane={{step:W.robotGraph,states,edges:[...edges.values()]}}/></div>
    {transitions.map(e => <p key={e.id}>{new Date(e.received_ms).toLocaleTimeString()} · {WORDS.system.robot[e.robot_state!]}{e.step && " · " + e.step.label}</p>)}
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
    <video ref={video} aria-label={W.replayVideo} src={clip.url} muted playsInline className="size-full object-cover" />
    {session.phoneCommand && <VisionPhoneLine text={session.phoneCommand} />}
  </div> : <p>{W.noVideo}</p>;
}

export function ManualSessionPane({ session, liveTrace=[] }: { session: SessionController; liveTrace?:readonly TraceRow[] }) {
  const [dialog, setDialog] = useState<"person" | "robot" | null>(null);
  const snapshot = session.shown;
  const robot = lastWhere(session.stateDeliveries, e => e.robot_state !== undefined)?.robot_state;
  const archiveStart = session.point.archiveStartSeq ?? 0;
  const entries = snapshot?.entries.filter(e => e.seq >= archiveStart) ?? [];
  const observation = clipObservation(entries, archiveStart, session.live ? undefined : session.clipStartMs);
  // 실행 중에는 FSM이 그 사이 낸 대기 판단 대신 실행 중인 판단을 보인다
  const running = runningDecision(entries, robot);
  const decision = running ?? snapshot?.runtime.decision;
  const tvResult=useMemo(()=>{
    const last=lastWhere(session.through,e=>e.topic==="/device/command" || (e.topic==="/device/changes" && !!e.power));
    const result=latestTvResult(session.through);
    if (!last || !result || snapshot?.entries.some(e=>{
      const o=e.observation;
      return o?.actor==="resident" && o.target===last.device_id && o.signal==="tv_"+last.power &&
        last.recording?.ref===o.evidence.ref && last.recording.offsetMs===o.evidence.offsetMs;
    })) return;
    return result;
  },[session.through,snapshot]);
  const verification=tvResult &&
    `TV ${W.power[tvResult.power]} 비전 확인 · 요청 후 ${(tvResult.elapsedMs/1000).toLocaleString("ko-KR",{maximumFractionDigits:2})}초`;
  // 녹화 재생의 사용자 상태는 근거 사진 시각(evidence.offsetMs)을 따른다
  const clip = session.live ? null : filmClock(session);
  const seen = clip && session.latest && session.clipRange ? observedPersonState(session.latest.entries, clip, session.clipRange) : undefined;
  const person = seen === undefined ? snapshot?.runtime.current : seen;
  // 트리거 줄은 사용자 상태 카드와 같은 근거를 쓴다: 녹화 재생은 근거 사진 시각, 실시간(또는 이 영상 관찰이 없으면)은 기록 차례
  const change = clip && session.latest && session.clipRange && seen !== undefined
    ? personChange(session.latest.entries, clip, session.clipRange) : personChange(entries);
  const activity = person ? W.states[person] : null;
  const robotState = robot ? WORDS.system.robot[robot] : null;
  return <div data-system-state className="flex h-full flex-col gap-3 overflow-y-auto pt-5 [&>section]:shrink-0">
    {session.error && <p role="alert">{session.error}</p>}
    <StatePair person={activity} robot={robotState} onOpen={snapshot ? setDialog : undefined} />
    <SceneGraphCard rows={sceneGraphRows(session.through)} change={change} />
    <SessionAgentTrace rows={session.live ? liveTrace : session.traceRows} targets={[decision?.target, snapshot?.runtime.decision?.target]} />
    <NodeBus events={session.through} verification={verification} />
    <DecisionCard action={decision && W.actions[decision.action]} lines={decisionDialogue(decision, observation, tvResult, !!running)}
      mascot={<MonitorMascot key={JSON.stringify([session.latest?.session, session.point.segment, session.live])}
        receipt={session.phoneAcknowledgement} active={session.exportTime === undefined && !session.error &&
          session.seekKey === null && (session.live || session.playing)} archiveAge={session.archivedNodAge} />} />
    <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogTitle>{dialog && W[dialog]}</DialogTitle>
        {snapshot && (dialog === "person" ? <StateDetails snap={snapshot}/> : <RobotDetails events={session.stateDeliveries}/>)}
      </DialogContent>
    </Dialog>
  </div>;
}

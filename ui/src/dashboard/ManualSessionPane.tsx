import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { RobotStep } from "../../../src/contract/machines";
import { VisionPhoneLine } from "../components/phone-top-line";
import { replayResource } from "../lib/replay-source";
import { FilmDetections } from "./FilmDetections";
import { FilmPoints } from "./FilmPoints";
import { DecisionCard, StatePair } from "./MonitorPane";
import { SessionAgentTrace } from "./SessionAgentTrace";
import type { TraceRow } from "../../../src/contract/trace";
import { latestTvResult } from "./observed-tv-result";
import { decisionDialogue } from "./decision-dialogue";
import { MonitorMascot } from "./MonitorMascot";
import { MonitorLayout } from "./MonitorLayout";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { Status } from "../components/ui/status";
import { filmClock, lastWhere } from "./manual-timeline";
import { cancelCauses, cancelledRun, cupConfirmedAt, displayTimerEnd, lastUserFsmJudgment, tvVacancyWait, userFsmDecision, userFsmState, userFsmTrigger } from "./user-fsm";
import { useCountdown } from "./use-countdown";
import { sceneGraphRows, type SceneRow } from "./scene-graph";
import { SceneGraphCard } from "./SceneGraphCard";
import { clipObservation, runningDecision } from "./monitor-view";
import type { useManualSession } from "./use-manual-session";
import { WORDS } from "./words";
import { FsmPane } from "./FsmPane";
import type { PaneEdge } from "./reflection";

const W = WORDS.manual;
const CUP_CONFIRMATION_MS = 5_000;
const CUP_ACTIONS = new Set<NonNullable<ManualSnapshot["runtime"]["decision"]>["action"]>(["inspect_cup", "carry_cup", "ask_resident"]);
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

export function ManualFilm({ session, showCommand = true }: { session:Pick<SessionController,"point"|"latest"|"playing"|"seekKey"> & Partial<Pick<SessionController,"videoClock"|"phoneCommand">>; showCommand?: boolean }) {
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
    <video ref={video} aria-label={W.replayVideo} src={replayResource(clip.url)} muted playsInline className="size-full object-cover" />
    <FilmDetections video={video} film={/\/([a-f0-9]{64})\.mp4$/.exec(clip.url)?.[1] ?? null} />
    <FilmPoints video={video} film={/\/([a-f0-9]{64})\.mp4$/.exec(clip.url)?.[1] ?? null} />
    {showCommand && session.phoneCommand && <VisionPhoneLine text={session.phoneCommand} />}
  </div> : <p>{W.noVideo}</p>;
}

export function ManualSessionPane({ session, liveTrace=[], liveStep, liveCommand, liveSceneRows, liveTimerEndMs, liveTvVacancyTimer, stage }: {
  session: SessionController; liveTrace?:readonly TraceRow[]; liveStep?: RobotStep | null; liveCommand?: string | null;
  liveSceneRows?:readonly SceneRow[] | null; liveTimerEndMs?: number | null; liveTvVacancyTimer?: boolean; stage?: ReactNode;
}) {
  const [dialog, setDialog] = useState<"person" | "robot" | null>(null);
  const snapshot = session.shown;
  const robotEvent = lastWhere(session.stateDeliveries, e => e.robot_state !== undefined);
  const robot = robotEvent?.robot_state;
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
    return { ...result, atMs: last.observed_ms };
  },[session.through,snapshot]);
  // 사용자 상태 카드와 Trigger 줄은 사용자 FSM 판단 노드의 판단(/userfsm/happened)을 받은 차례로 읽는다(장면 그래프 표와 같은 근거)
  const activity = userFsmState(session.through);
  const trigger = userFsmTrigger(session.through);
  // 현재 판단 카드는 사용자 FSM 행동과 그 실행 기록을 따른다. 사용자 FSM 판단이 없는 옛 기록만 옛 학습 판단을 보인다
  const traceRows = session.live ? liveTrace : session.traceRows;
  const causes = cancelCauses(session.through);
  const judgment = lastUserFsmJudgment(session.through);
  const detailedActivities = Object.values(judgment?.userfsm?.activities ?? {}).join(", ") || activity;
  const end = session.live && liveTimerEndMs !== undefined ? liveTimerEndMs : displayTimerEnd(judgment?.userfsm?.timer_ends, judgment?.userfsm?.timer_end_ms);
  const clip = !session.live && filmClock(session);
  const start = session.clipStartMs;
  const film = clip && start !== undefined ? { startMs: start, source: replayResource(clip.url), video: session.videoClock } : undefined;
  const frame = session.live ? undefined : film && clip ? film.startMs + (session.exportTime ?? clip.seconds * 1000) : judgment?.observed_ms;
  const timer = useCountdown(session.live || frame !== undefined ? end : null, frame, session.exportTime === undefined ? film : undefined);
  const liveVacancy = session.live && liveTvVacancyTimer && timer !== null;
  const fsmDecision = liveVacancy ? tvVacancyWait(timer)
    : userFsmDecision(session.through, entries, tvResult, traceRows.flatMap(row => cancelledRun(row, causes) ?? []), timer, traceRows);
  const confirmation = fsmDecision?.confirmation;
  const step = session.live && liveStep !== undefined ? liveStep : robotEvent?.step;
  const manualChoice = !confirmation && decision?.target && CUP_ACTIONS.has(decision.action) &&
    entries.find(entry => entry.runtime.decision?.id === decision.id);
  const manualProof = manualChoice && decision?.target && snapshot && cupConfirmedAt({
    target: decision.target, since: manualChoice.atMs, session: snapshot.session, planId: step?.plan_id, decisionId: decision.id,
  }, traceRows, entries, session.through);
  const cupAt = confirmation?.kind === "cup_empty" ? confirmation.atMs : typeof manualProof === "number" ? manualProof : undefined;
  const cupUntil = cupAt === undefined ? null : cupAt + CUP_CONFIRMATION_MS;
  const cupRemaining = useCountdown(cupUntil, frame, session.exportTime === undefined ? film : undefined);
  const confirmed = confirmation?.kind === "tv_off" ? W.userFsm.tvOffSeen
    : cupRemaining !== null && cupRemaining > 0 ? W.userFsm.cupEmptySeen : undefined;
  const history = session.live ? "live" : "replay";
  return <>
    <MonitorLayout stage={stage} summary={<>
      {session.error && <p role="alert">{session.error}</p>}
      <DecisionCard action={fsmDecision ? fsmDecision.action : decision && W.actions[decision.action]}
        step={step}
        command={session.live ? liveCommand : session.phoneCommand} trace={traceRows} confirmation={confirmed}
        timerSeconds={timer}
        lines={fsmDecision?.lines ?? decisionDialogue(decision, observation, tvResult, !!running)}
        mascot={<MonitorMascot key={JSON.stringify([session.latest?.session, session.point.segment, session.live])}
          receipt={session.phoneAcknowledgement} active={session.exportTime === undefined && !session.error &&
            session.seekKey === null && (session.live || session.playing)} archiveAge={session.archivedNodAge} />} />
      <StatePair person={activity} robot={robot ?? null} onOpen={snapshot ? setDialog : undefined} />
    </>} evidence={<>
      <SceneGraphCard rows={sceneGraphRows(session.through) ?? (session.live ? liveSceneRows ?? null : null)} trigger={trigger} />
      <SessionAgentTrace key={JSON.stringify([session.latest?.session, session.point.segment, session.live])} rows={traceRows} history={history}
        archiveStartMs={session.live ? undefined : session.clipStartMs ?? 0}
        targets={[decision?.target, snapshot?.runtime.decision?.target]} causes={causes} deliveries={session.through} userFsmRecord={session.userFsmRecord} />
    </>} />
    <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogTitle>{dialog && W[dialog]}</DialogTitle>
        {snapshot && (dialog === "person" ? <>
          {detailedActivities && <p>{detailedActivities}</p>}
          <StateDetails snap={snapshot}/>
        </> : <RobotDetails events={session.stateDeliveries}/>)}
      </DialogContent>
    </Dialog>
  </>;
}

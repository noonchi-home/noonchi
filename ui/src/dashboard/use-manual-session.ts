import { useEffect, useMemo, useRef, useState } from "react";
import type { ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { SessionTraceRevision } from "../../../src/contract/trace.ts";
import { recentSessionTraceRows, recordedTraceAt, userFsmRecord } from "./session-trace";
import { api } from "../lib/api";
import { replayResource, selectedReplay } from "../lib/replay-source";
import { userFsmState, userFsmTimer, userFsmTrigger } from "./user-fsm";
import { archiveFrameAt, deliveriesThrough, filmClock, filmSegment, historyAt, lastWhere, sessionTimeline, START, stateDeliveriesAt } from "./manual-timeline";
import { sceneGraphRows } from "./scene-graph";
import { runningDecision } from "./monitor-view";
import { recordedEntities } from "./recorded-entities";
import { recordedPhoneCommand } from "./recorded-phone-command";
import { archivedNodAge, phoneAcknowledgements } from "./phone-acknowledgements";
import { WORDS } from "./words";

const BASE = "/api/manual-learning";
export function useManualSession(connection: number, film: string | null = null, television: string | null = null) {
  const [latest, setLatest] = useState<ManualSnapshot | null>(null);
  const [past, setPast] = useState<ManualSnapshot | null>(null);
  const [events, setEvents] = useState<StoredNodeDelivery[]>([]);
  const [traceHistory,setTraceHistory] = useState<SessionTraceRevision[]>([]);
  const [key, setKey] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [take, setTake] = useState<{ session: string; film: string; segment: string } | null>(null);
  const [seekKey, setSeekKey] = useState<string | null>(null);
  const clock = useRef<{offset:number; started:number|null}>({offset:0,started:null});
  const videoClock = useRef<HTMLVideoElement>(null);
  const exportClock = !!film && new URLSearchParams(location.search).get("archiveExport") === "1";
  const [frameMs,setFrameMs] = useState(0);
  const [scrub,setScrub] = useState<{key:string;ms:number}|null>(null);
  useEffect(() => {
    if (!exportClock) return;
    const move=(event:Event) => {
      const ms=(event as CustomEvent<unknown>).detail;
      if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) setFrameMs(prior => Math.max(prior,ms));
    };
    window.addEventListener("noonchi-archive-frame",move);
    return () => { window.removeEventListener("noonchi-archive-frame",move); };
  },[exportClock]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let current = "";
    let afterId = 0;
    let deliveries: StoredNodeDelivery[] = [];
    let traceAfterId=0;
    let revisions:SessionTraceRevision[]=[];
    async function poll() {
      try {
        const r = await api<ManualSnapshot>(replayResource(BASE));
        if (!active) return;
        if (!r.ok || !r.json?.session) {
          if (r.status === 404) { setLatest(null); setEvents([]); setTraceHistory([]); return; }
          throw new Error();
        }
        const snapshot = r.json;
        if (current !== snapshot.session) {
          if (current) { setKey(null); setSeekKey(null); setPlaying(false); clock.current={offset:0,started:null}; }
          current = snapshot.session; afterId = 0; deliveries = []; traceAfterId=0; revisions=[];
        }
        for (;;) {
          const page = await api<{ events: StoredNodeDelivery[]; trace?:SessionTraceRevision[] }>(replayResource(BASE + "/bus?seq=" + snapshot.seq + "&afterId=" + afterId + "&limit=200&traceAfterId="+traceAfterId));
          if (!active) return;
          if (!page.ok || !page.json) throw new Error();
          const next = page.json.events.filter(e => e.session === current && e.id > afterId);
          if (next.length) {
            deliveries = [...deliveries, ...next]; afterId = Math.max(...next.map(e => e.id));
          }
          const traces=(page.json.trace??[]).filter(e=>e.session===current && e.id>traceAfterId);
          if (traces.length) { revisions=[...revisions,...traces]; traceAfterId=traces[traces.length-1]!.id; }
          if (next.length < 200 && traces.length<200) break;
        }
        setLatest(snapshot);
        setEvents(deliveries);
        setTraceHistory(revisions);
        setError(msg => msg === WORDS.manual.unavailable ? "" : msg);
        if (exportClock || selectedReplay()) return;
      } catch { if (active) setError(WORDS.manual.unavailable); }
      if (active) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, exportClock]);
  const session = latest?.session;
  const timeline = useMemo(() => sessionTimeline(latest?.entries ?? [], events, traceHistory), [latest, events, traceHistory]);
  /** 사용자 FSM 기록이면 Agent Trace는 기록 처음부터 사용자 FSM 흐름 줄만 보인다(recentSessionTraceRows). */
  const fsmRecord = useMemo(() => userFsmRecord(traceHistory), [traceHistory]);
  const pinned = take && take.session === session && take.film === film ? take.segment : undefined;
  const points = useMemo(() => film === null ? timeline : filmSegment(timeline, film, pinned), [timeline, film, pinned]);
  const acknowledgements = useMemo(() => phoneAcknowledgements(points), [points]);
  const first = points[0];
  const clipStarts=useMemo(()=>{
    const starts=new Map<string,number>();
    for (const p of points) if (p.segment && p.playback && !starts.has(p.segment)) {
      starts.set(p.segment,(p.playbackCaptureMs??p.atMs)-Math.round(p.playback.seconds*1000));
    }
    return starts;
  },[points]);
  /** 클립마다 순번 범위: 녹화 재생의 사용자 상태는 이 범위의 같은 영상 관찰만 본다. */
  const clipRanges=useMemo(()=>{
    const ranges=new Map<string,{from:number;to:number}>();
    for (const p of points) if (p.segment) {
      const r=ranges.get(p.segment);
      ranges.set(p.segment,r ? {from:Math.min(r.from,p.seq),to:Math.max(r.to,p.seq)} : {from:p.seq,to:p.seq});
    }
    return ranges;
  },[points]);
  useEffect(() => {
    if (!exportClock || !latest || !first?.playback) return;
    const inspect=(e:Event) => {
      const {times,updates}=(e as CustomEvent<{times:number[];updates:number[]}>).detail;
      let previous="";
      for (const [i,ms] of times.entries()) {
        const {index,point}=archiveFrameAt(points,ms);
        const history=historyAt(latest.entries,point,false);
        const through=deliveriesThrough(events,point);
        const visible=stateDeliveriesAt(events,through,point,history.seq,history.captureMs);
        const entries=point.archiveStartSeq===undefined ? latest.entries : latest.entries.filter(row=>row.seq>=point.archiveStartSeq!);
        const space=recordedEntities({entries,session:latest.session,seq:history.seq},visible,point.playback,through,television);
        const rows=recordedTraceAt(traceHistory,point,clipStarts.get(point.segment??"")??0);
        // 화면과 같은 판단 대상으로 거른 Agent Trace, 근거 사진 시각의 사용자 상태(ManualSessionPane)
        const known=entries.filter(row=>row.seq<=history.seq);
        const decision=known.at(-1)?.runtime.decision;
        const running=runningDecision(known,lastWhere(visible,e=>e.robot_state!==undefined)?.robot_state);
        const trace=recentSessionTraceRows(rows,[running?.target,decision?.target],[],fsmRecord,through,clipStarts.get(point.segment??"")??0)
          .map(row=>[row.id,row.rev,row.outputIndex,row.fsm]);
        // 사용자 상태 카드·장면 그래프 카드(받은 장면 답)·Trigger 줄도 화면처럼 센다(ManualSessionPane)
        const person=userFsmState(through);
        const scene=sceneGraphRows(through);
        const trigger=userFsmTrigger(through);
        const command=recordedPhoneCommand(points,index,false,point);
        const start = clipStarts.get(point.segment ?? "");
        const state=JSON.stringify([point.key,history.seq,visible.length,space,trace,person,userFsmTimer(through,start === undefined ? undefined : start+ms),scene,trigger,command,archivedNodAge(acknowledgements[index], ms)]);
        if (state!==previous) { updates.push(i); previous=state; }
      }
    };
    window.addEventListener("noonchi-archive-updates",inspect);
    return () => window.removeEventListener("noonchi-archive-updates",inspect);
  },[exportClock,latest,first,points,events,television,acknowledgements,traceHistory,clipStarts,fsmRecord]);
  useEffect(() => {
    if (film === null || !session || !first?.segment || pinned) return;
    setTake({ session, film, segment: first.segment });
    clock.current = { offset: first.timeMs ?? 0, started: performance.now() };
    setKey(first.key);
    setSeekKey(null);
    setPlaying(!exportClock);
  }, [session, film, first, pinned, exportClock]);
  const live = key === null && film === null;
  const fixed = useMemo(()=>exportClock ? archiveFrameAt(points,frameMs)
    : scrub && scrub.key === key ? archiveFrameAt(points,scrub.ms) : null,[exportClock,points,frameMs,scrub,key]);
  const index = fixed?.index ?? (live ? points.length - 1 : Math.max(0, points.findIndex(p => p.key === key)));
  const point = fixed?.point ?? points[index] ?? START;
  const traceRows=useMemo(()=>live ? [] : recordedTraceAt(traceHistory,point,clipStarts.get(point.segment??"")??0),
    [live,traceHistory,point,clipStarts]);
  const phoneCommand = useMemo(() => live ? null : recordedPhoneCommand(points, index, seekKey === point.key, point),
    [live, points, index, seekKey, point]);
  const latestSeq = latest?.seq;
  const {seq, captureMs} = useMemo(() => live ? {seq:point.seq,captureMs:undefined}
    : historyAt(latest?.entries ?? [],point,seekKey === point.key), [live, latest, point, seekKey]);
  useEffect(() => {
    let active = true;
    if (session && seq !== latestSeq) {
      void api<ManualSnapshot>(replayResource(BASE + "?seq=" + seq)).then(r => {
        if (!active) return;
        if (r.ok && r.json?.session === session) setPast(r.json);
        else setError(WORDS.manual.unavailable);
      }).catch(() => { if (active) setError(WORDS.manual.unavailable); });
    }
    return () => { active = false; };
  }, [seq, latestSeq, session]);
  const shown = seq === latestSeq ? latest : past?.session === session && past?.seq === seq ? past : null;
  useEffect(() => {
    if (!exportClock || !pinned || !shown || error || !first?.playback) return;
    const root=document.documentElement;
    root.dataset.archiveFrameMs=String(frameMs);
    root.dataset.archiveSeq=String(seq);
    root.dataset.archiveSegment=pinned;
    return () => { delete root.dataset.archiveFrameMs; };
  },[exportClock,pinned,shown,error,frameMs,seq,first]);
  const through = useMemo(() => deliveriesThrough(events, point), [events, point]);
  const stateDeliveries = useMemo(() => stateDeliveriesAt(events,through,point,seq,captureMs),
    [events,through,point,seq,captureMs]);
  const space = useMemo(() => {
    if (!latest) return null;
    const clip = live ? null : filmClock({ latest, seekKey, point });
    const entries = point.archiveStartSeq === undefined ? latest.entries : latest.entries.filter(e => e.seq >= point.archiveStartSeq!);
    return recordedEntities({ entries, session: latest.session, seq }, stateDeliveries, clip, through, television);
  }, [latest, live, seekKey, point, seq, stateDeliveries, through, television]);
  const next = points[index + 1];
  useEffect(() => {
    if (!playing || clock.current.started === null) return;
    if (!next) {
      const stop = () => { clock.current={offset:point.timeMs??0,started:null}; setPlaying(false); };
      const video = videoClock.current;
      if (point.archiveEnd && video && !video.ended) {
        video.addEventListener("ended",stop,{once:true});
        return () => video.removeEventListener("ended",stop);
      }
      stop(); return;
    }
    if (videoClock.current && point.segment && point.segment === next.segment && next.playback) {
      const target=next.playback;
      let timer: ReturnType<typeof setTimeout>;
      const advance = () => {
        const video=videoClock.current;
        if (video?.readyState && !video.seeking && video.currentSrc.endsWith(target.url)) {
          const sourceSeconds = video.currentTime;
          const remaining = (target.seconds - sourceSeconds) * 1000;
          if (remaining <= 0) {
            let due = next;
            let dueSeconds = target.seconds;
            for (let i = index + 2; i < points.length; i++) {
              const candidate = points[i];
              const playback = candidate.playback;
              if (candidate.segment !== next.segment || playback?.url !== target.url || playback.seconds > sourceSeconds) break;
              due = candidate;
              dueSeconds = playback.seconds;
            }
            clock.current={offset:(due.timeMs??0)+(sourceSeconds-dueSeconds)*1000,started:performance.now()};
            setKey(due.key);
            return;
          }
          timer=setTimeout(advance,Math.max(8,Math.min(remaining,200)));
        } else timer=setTimeout(advance,30);
      };
      advance();
      return () => clearTimeout(timer);
    }
    const elapsed = clock.current.offset + performance.now() - clock.current.started;
    const remaining = Math.max(0,(next.timeMs??0)-elapsed);
    const timer = setTimeout(() => setKey(next.key), Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [playing, points, index, point, next]);
  const seek = (i: number) => {
    const target=points[i];
    setScrub(null);
    clock.current={offset:target?.timeMs??0,started:null};
    setPlaying(false); setKey(target?.key??null); setSeekKey(target?.key??null);
  };
  const seekFilmMs = (request: number) => {
    const video=videoClock.current;
    if (!film || !video || !first?.playback || !Number.isFinite(request) || !Number.isFinite(video.duration)) return;
    const ms=Math.min(Math.max(0,request),video.duration*1000);
    const {point:at} = archiveFrameAt(points,ms);
    video.currentTime=ms/1000;
    clock.current={offset:(first.timeMs ?? 0) + ms - first.playback.seconds*1000,started:null};
    setPlaying(false); setSeekKey(null); setKey(at.key); setScrub({key:at.key,ms});
  };
  const toggle = () => {
    if (playing) {
      const current=clock.current;
      if (current.started !== null) current.offset+=performance.now()-current.started;
      current.started=null; setPlaying(false); return;
    }
    if (!next && (!film || !videoClock.current || videoClock.current.ended)) {
      if (film && videoClock.current) videoClock.current.currentTime=0;
      setScrub(null); setKey(film ? first?.key ?? START.key : START.key); clock.current.offset=0;
    }
    else if (seekKey !== null) clock.current.offset=point.timeMs??0;
    clock.current.started=performance.now(); setSeekKey(null); setPlaying(true);
  };
  return { latest, shown, seq, point, through, stateDeliveries, space, videoClock, phoneCommand, points, index, count: points.length, live, playing, error, traceRows, userFsmRecord: fsmRecord,
    phoneAcknowledgement: acknowledgements[index]?.id,
    archivedNodAge: exportClock ? archivedNodAge(acknowledgements[index], frameMs) : undefined,
    exportTime:exportClock ? frameMs : undefined,
    /** 지금 영상 0초의 캡처 시각(ms). 영상 밖이면 undefined. */
    clipStartMs: clipStarts.get(point.segment ?? ""),
    /** 지금 클립의 순번 범위. 영상 밖이면 undefined. */
    clipRange: clipRanges.get(point.segment ?? ""),
    seek, seekFilmMs, seekKey, goLive: () => { setPlaying(false); setKey(null); setSeekKey(null); setScrub(null); }, toggle };
}

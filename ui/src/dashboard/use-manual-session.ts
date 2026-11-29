import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { api } from "../lib/api";
import { deliveriesThrough, filmClock, filmSegment, historyAt, sessionTimeline, START } from "./manual-timeline";
import { recordedEntities } from "./recorded-entities";
import { recordedPhoneCommand } from "./recorded-phone-command";
import { WORDS } from "./words";

const BASE = "/api/manual-learning";
export function useManualSession(enabled: boolean, connection: number, film: string | null = null, television: string | null = null) {
  const [latest, setLatest] = useState<ManualSnapshot | null>(null);
  const [past, setPast] = useState<ManualSnapshot | null>(null);
  const [events, setEvents] = useState<StoredNodeDelivery[]>([]);
  const [key, setKey] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [take, setTake] = useState<{ session: string; film: string; segment: string } | null>(null);
  const [seekKey, setSeekKey] = useState<string | null>(null);
  const clock = useRef<{offset:number; started:number|null}>({offset:0,started:null});
  const videoClock = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const request = useRef<{ session: string; seq: number; id: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let current = "";
    let afterId = 0;
    let deliveries: StoredNodeDelivery[] = [];
    async function poll() {
      try {
        const r = await api<ManualSnapshot>(BASE);
        if (!active) return;
        if (!r.ok || !r.json?.session) {
          if (r.status === 404) { setLatest(null); setEvents([]); return; }
          throw new Error();
        }
        const snapshot = r.json;
        if (current !== snapshot.session) {
          if (current) { setKey(null); setSeekKey(null); setPlaying(false); clock.current={offset:0,started:null}; }
          current = snapshot.session; afterId = 0; deliveries = [];
        }
        for (;;) {
          const page = await api<{ events: StoredNodeDelivery[] }>(BASE + "/bus?seq=" + snapshot.seq + "&afterId=" + afterId + "&limit=200");
          if (!active) return;
          if (!page.ok || !page.json) throw new Error();
          const next = page.json.events.filter(e => e.session === current && e.id > afterId);
          if (next.length) {
            deliveries = [...deliveries, ...next]; afterId = Math.max(...next.map(e => e.id));
          }
          if (next.length < 200) break;
        }
        setLatest(snapshot);
        setEvents(deliveries);
        setError(msg => msg === WORDS.manual.unavailable ? "" : msg);
      } catch { if (active) setError(WORDS.manual.unavailable); }
      if (active) timer = setTimeout(poll, 1500);
    }
    if (enabled) void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [enabled, connection, refresh]);
  const session = latest?.session;
  const timeline = useMemo(() => sessionTimeline(latest?.entries ?? [], events), [latest, events]);
  const pinned = take && take.session === session && take.film === film ? take.segment : undefined;
  const points = useMemo(() => film === null ? timeline : filmSegment(timeline, film, pinned), [timeline, film, pinned]);
  const first = points[0];
  useEffect(() => {
    if (film === null || !session || !first?.segment || pinned) return;
    setTake({ session, film, segment: first.segment });
    clock.current = { offset: first.timeMs ?? 0, started: performance.now() };
    setKey(first.key);
    setSeekKey(null);
    setPlaying(true);
  }, [session, film, first, pinned]);
  const live = key === null && film === null;
  const index = live ? points.length - 1 : Math.max(0, points.findIndex(p => p.key === key));
  const point = points[index] ?? START;
  const phoneCommand = useMemo(() => live ? null : recordedPhoneCommand(points, index, seekKey === point.key),
    [live, points, index, seekKey, point.key]);
  const latestSeq = latest?.seq;
  const {seq, captureMs} = useMemo(() => live ? {seq:point.seq,captureMs:undefined}
    : historyAt(latest?.entries ?? [],point,seekKey === point.key), [live, latest, point, seekKey]);
  useEffect(() => {
    let active = true;
    if (session && seq !== latestSeq) {
      void api<ManualSnapshot>(BASE + "?seq=" + seq).then(r => {
        if (!active) return;
        if (r.ok && r.json?.session === session) setPast(r.json);
        else setError(WORDS.manual.unavailable);
      }).catch(() => { if (active) setError(WORDS.manual.unavailable); });
    }
    return () => { active = false; };
  }, [seq, latestSeq, session]);
  const shown = seq === latestSeq ? latest : past?.session === session && past?.seq === seq ? past : null;
  const through = useMemo(() => deliveriesThrough(events, point), [events, point]);
  const stateDeliveries = useMemo(() => captureMs === undefined ? through
    : through.filter(e => e.seq <= seq && e.received_ms <= captureMs), [through, seq, captureMs]);
  const space = useMemo(() => {
    if (!latest) return null;
    const clip = live ? null : filmClock({ latest, seekKey, point });
    return recordedEntities({ entries: latest.entries, session: latest.session, seq }, stateDeliveries, clip, through, television);
  }, [latest, live, seekKey, point, seq, stateDeliveries, through, television]);
  const next = points[index + 1];
  useEffect(() => {
    if (!playing || clock.current.started === null) return;
    if (!next) { clock.current={offset:point.timeMs??0,started:null}; setPlaying(false); return; }
    if (videoClock.current && point.segment && point.segment === next.segment && next.playback) {
      const target=next.playback;
      let timer: ReturnType<typeof setTimeout>;
      const advance = () => {
        const video=videoClock.current;
        if (video?.readyState && !video.seeking && video.currentSrc.endsWith(target.url)) {
          const remaining=(target.seconds-video.currentTime)*1000;
          if (remaining<=0) {
            clock.current={offset:(next.timeMs??0)-remaining,started:performance.now()};
            setKey(next.key);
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
  }, [playing, next?.key, next?.timeMs, point.key, point.timeMs]);
  const seek = (i: number) => {
    const target=points[i];
    clock.current={offset:target?.timeMs??0,started:null};
    setPlaying(false); setKey(target?.key??null); setSeekKey(target?.key??null);
  };
  const toggle = () => {
    if (playing) {
      const current=clock.current;
      if (current.started !== null) current.offset+=performance.now()-current.started;
      current.started=null; setPlaying(false); return;
    }
    if (!next) { setKey(START.key); clock.current.offset=0; }
    else if (seekKey !== null) clock.current.offset=point.timeMs??0;
    clock.current.started=performance.now(); setSeekKey(null); setPlaying(true);
  };
  const reflect = useCallback(async () => {
    if (!latest || !live || busy.current) return;
    busy.current = true; setSending(true); setError("");
    if (request.current?.session !== latest.session || request.current.seq !== latest.seq) {
      const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,"0")).join("");
      request.current = { session: latest.session, seq: latest.seq, id };
    }
    try {
      const r = await api(BASE + "/reflect", { requestId: request.current.id, expectedSeq: latest.seq });
      if (!r.ok) throw new Error();
      setRefresh(n => n + 1);
    } catch { setError(WORDS.manual.reflectError); }
    finally { busy.current = false; setSending(false); }
  }, [latest, live]);
  return { latest, shown, seq, point, through, stateDeliveries, space, videoClock, phoneCommand, index, count: points.length, live, playing, sending, error,
    reflect, seek, seekKey, goLive: () => { setPlaying(false); setKey(null); setSeekKey(null); }, toggle };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { api } from "../lib/api";
import { deliveriesThrough, sessionTimeline, START } from "./manual-timeline";
import { WORDS } from "./words";

const BASE = "/api/manual-learning";
export function useManualSession(enabled: boolean, connection: number) {
  const [latest, setLatest] = useState<ManualSnapshot | null>(null);
  const [past, setPast] = useState<ManualSnapshot | null>(null);
  const [events, setEvents] = useState<StoredNodeDelivery[]>([]);
  const [key, setKey] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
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
          if (current) { setKey(null); setPlaying(false); }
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
  const points = useMemo(() => sessionTimeline(latest?.entries ?? [], events), [latest, events]);
  const index = key === null ? points.length - 1 : Math.max(0, points.findIndex(p => p.key === key));
  const point = points[index] ?? START;
  const latestSeq = latest?.seq;
  const session = latest?.session;
  useEffect(() => {
    let active = true;
    if (session && point.seq !== latestSeq) {
      void api<ManualSnapshot>(BASE + "?seq=" + point.seq).then(r => {
        if (!active) return;
        if (r.ok && r.json?.session === session) setPast(r.json);
        else setError(WORDS.manual.unavailable);
      }).catch(() => { if (active) setError(WORDS.manual.unavailable); });
    }
    return () => { active = false; };
  }, [point.seq, latestSeq, session]);
  const shown = point.seq === latestSeq ? latest : past?.session === session && past?.seq === point.seq ? past : null;
  const through = useMemo(() => deliveriesThrough(events, point), [events, point]);
  const next = points[index + 1];
  useEffect(() => {
    if (!playing || !shown) return;
    if (!next) { setPlaying(false); return; }
    const nowObservation = latest?.entries.find(e => e.seq === point.seq)?.observation;
    const nextObservation = latest?.entries.find(e => e.seq === next.seq)?.observation;
    const sameScene = point.seq === next.seq || (nowObservation && nextObservation && nowObservation.scene === nextObservation.scene);
    const elapsed = sameScene ? Math.max(0, next.atMs - point.atMs) : 0;
    const timer = setTimeout(() => setKey(next.key), Math.min(elapsed, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [playing, shown?.seq, next?.key, next?.atMs, point.key, point.atMs]);
  const seek = (i: number) => { setPlaying(false); setKey(points[i]?.key ?? null); };
  const reflect = useCallback(async () => {
    if (!latest || key !== null || busy.current) return;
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
  }, [latest, key]);
  return { latest, shown, point, through, index, count: points.length, live: key === null, playing, sending, error,
    reflect, seek, goLive: () => { setPlaying(false); setKey(null); },
    toggle: () => { if (!playing && !next) setKey(START.key); setPlaying(!playing); } };
}

import type { ManualEntry, ManualEvidence, ManualSignal, ManualSnapshot, ManualState } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { SessionTraceRevision } from "../../../src/contract/trace.ts";

interface FilmPosition {url:string; seconds:number}
export interface SessionPoint {
  key:string; seq:number; atMs:number; delivery?:StoredNodeDelivery; trace?:SessionTraceRevision;
  receipt?:ManualEntry["receipt"];
  recording?:FilmPosition | null; playback?:FilmPosition; playbackCaptureMs?:number;
  timeMs?:number; segment?:string; scene?:string; archiveStartSeq?:number; archiveEnd?:true;
}
export const START: SessionPoint = { key: "start", seq: 0, atMs: 0 };
export function lastWhere<T>(rows: readonly T[], matches: (row: T) => boolean) {
  for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i]!)) return rows[i];
  return undefined;
}

/** Select one continuous pass so a monitor never jumps to another take. */
export function filmSegment(points: SessionPoint[], film: string, pinned?: string) {
  const segment = pinned ?? lastWhere(points, point => !!point.segment && !!point.playback &&
    (film === "latest" || point.playback.url === "/api/manual-learning/video/" + film + ".mp4"))?.segment;
  return segment ? points.filter(point => point.segment === segment) : [];
}

/** Advance the selected archive at source time, including the interval before its first journal event. */
export function archiveFrameAt(points: SessionPoint[], ms:number) {
  const first=points[0];
  if (!first?.playback) return {index:-1,point:START};
  const seconds=ms/1000;
  let index=points.length-1;
  while (index >= 0 && (!points[index].playback || points[index].playback!.seconds > seconds)) index--;
  const anchor=index < 0 ? first : points[index];
  const playback={url:first.playback.url,seconds};
  const delta=ms-anchor.playback!.seconds*1000;
  const capture=anchor.playbackCaptureMs === undefined ? undefined : anchor.playbackCaptureMs+delta;
  const point:SessionPoint=index < 0 ? {key:"archive-prefix",seq:Math.max(0,first.seq-1),atMs:first.atMs+delta,
    segment:first.segment,archiveStartSeq:first.seq,playback,playbackCaptureMs:capture} :
    {...anchor,playback,playbackCaptureMs:capture};
  return {index,point};
}

export function sessionTimeline(entries: ManualEntry[], events: StoredNodeDelivery[], revisions: SessionTraceRevision[] = []): SessionPoint[] {
  const points: SessionPoint[] = entries.map(e => ({key:"entry-" + e.seq,seq:e.seq,atMs:e.atMs,receipt:e.receipt,recording:entryRecording(e),scene:e.replayBoundary?.scene ?? e.observation?.scene}));
  for (const e of events) {
    if (e.seq >= 0) points.push({key:"delivery-" + e.id,seq:e.seq,atMs:e.received_ms,delivery:e,recording:deliveryRecording(e)});
  }
  for (const trace of revisions) points.push({key:"trace-"+trace.id,seq:trace.seq,atMs:trace.atMs,trace});
  points.sort((a, b) => a.seq - b.seq || (a.delivery?.id ?? a.trace?.id ?? 0) - (b.delivery?.id ?? b.trace?.id ?? 0));
  const hints = new Map<string,FilmPosition>();
  for (const e of entries) {
    const evidence = e.observation?.evidence;
    if (evidence?.medium !== "simulated" && evidence?.medium !== "device") continue;
    const hint = position(evidence);
    if (hint) hints.set("entry-"+e.seq,hint);
  }
  let previous = -1;
  let latestCapture = -Infinity;
  const capturedOffsets = new Map<number, number>();
  let scene:string|undefined;
  const archiveEdges = new Map(entries.flatMap(e => e.replayBoundary ? [[e.seq, e.replayBoundary.edge] as const] : []));
  let archiveStartSeq:number|undefined;
  for (let i=0;i<points.length;i++) {
    const p = points[i]!;
    const edge = !p.delivery && !p.trace && archiveEdges.get(p.seq);
    if (edge === "first") { previous=-1; latestCapture=-Infinity; archiveStartSeq=p.seq; }
    if (archiveStartSeq !== undefined) p.archiveStartSeq=archiveStartSeq;
    if (edge === "last") { p.archiveEnd=true; archiveStartSeq=undefined; }
    const left = points[previous], start = left?.playback;
    // An observation can be journalled seconds after its source frame and after newer frames.
    const sourceCapture = !p.delivery && p.recording && p.recording.url === start?.url ? capturedOffsets.get(p.recording.seconds) : undefined;
    const capture = p.delivery ? p.delivery.observed_ms : sourceCapture ?? p.atMs;
    const hint = hints.get(p.key);
    let anchor = p.recording;
    if (hint && start?.url === hint.url && start.seconds <= hint.seconds) {
      for (let j=i+1;j<points.length;j++) {
        const next=points[j]!;
        if (hints.has(next.key) || next.recording===undefined) continue;
        if (next.recording?.url===hint.url && (next.delivery?.observed_ms ?? next.atMs)<p.atMs) continue;
        if (next.recording?.url===hint.url && next.recording.seconds>=hint.seconds) anchor=hint;
        break;
      }
    }
    // A delayed result still has its exact frame on manual seek. It cannot rewind continuous playback.
    if (p.recording !== undefined && capture !== undefined) {
      if (capture < latestCapture) {
        if (!p.recording || p.recording.url !== points[previous]?.playback?.url) previous=-1;
        continue;
      }
      latestCapture = capture;
    }
    if (p.scene) {
      if (scene !== undefined && scene !== p.scene && !(left?.delivery && anchor?.url === start?.url)) previous=-1;
      scene=p.scene;
    }
    if (anchor === null) { previous=-1; continue; }
    if (!anchor) continue;
    p.playback = anchor;
    p.playbackCaptureMs = capture;
    const continuous=previous>=0 && left && start?.url === p.playback.url && start.seconds <= p.playback.seconds;
    if (!continuous) capturedOffsets.clear();
    if (p.delivery && p.recording && capture !== undefined) capturedOffsets.set(p.recording.seconds, capture);
    p.segment=continuous ? left.segment : p.key;
    if (continuous && p.atMs > left.atMs) {
      for (let j=previous+1;j<i;j++) {
        const between = points[j]!;
        const fraction = Math.max(0,Math.min(1,(between.atMs-left.atMs)/(p.atMs-left.atMs)));
        between.playback = {url:start.url,seconds:start.seconds + fraction*(p.playback.seconds-start.seconds)};
        if (left.playbackCaptureMs !== undefined && capture !== undefined)
          between.playbackCaptureMs = left.playbackCaptureMs + fraction*(capture-left.playbackCaptureMs);
        between.segment=p.segment;
      }
    }
    previous = i;
  }
  let timeMs = 0;
  for (let i=0;i<points.length;i++) {
    const p=points[i]!, before=points[i-1];
    if (before?.playback && p.playback && before.segment === p.segment)
      timeMs += Math.max(0,(p.playback.seconds-before.playback.seconds)*1000);
    else if (before && !p.playback && !before.playback && p.seq === before.seq)
      timeMs += Math.max(0,p.atMs-before.atMs);
    p.timeMs=timeMs;
  }
  return [START, ...points];
}

/** 녹화 재생의 사용자 상태: 지금 영상 시각 이하의 근거 시각을 가진 같은 영상 관찰 중 마지막 관찰 뒤의 FSM 상태.
 *  range는 이 클립의 순번 범위다(같은 영상을 나중에 다시 튼 관찰을 섞지 않는다).
 *  이 영상 관찰이 아직 없으면 그 첫 관찰 앞의 상태, 범위 안에 이 영상 관찰이 하나도 없으면 undefined. */
export function observedPersonState(entries: readonly ManualEntry[], clip: FilmPosition, range: {from:number; to:number}): ManualState | null | undefined {
  const nowMs = Math.round(clip.seconds * 1000);
  let first: ManualEntry | undefined, last: ManualEntry | undefined, lastMs = -Infinity;
  for (const e of entries) {
    const evidence = e.observation?.evidence;
    if (!evidence || e.seq < range.from || e.seq > range.to || position(evidence)?.url !== clip.url) continue;
    first ??= e;
    if (evidence.offsetMs <= nowMs && evidence.offsetMs >= lastMs) { last = e; lastMs = evidence.offsetMs; }
  }
  if (last) return last.runtime.current;
  if (!first) return undefined;
  const firstSeq = first.seq;
  return lastWhere(entries, e => e.seq < firstSeq)?.runtime.current ?? null;
}

/** 사용자 FSM의 마지막 바뀜(전 → 후)과 그 근거 관찰 신호. 바뀐 때부터 다음 바뀜까지 같은 값이다.
 *  clip·range가 있으면 녹화 재생: observedPersonState와 같은 관찰(이 클립의 같은 영상, 근거 시각이 지금 영상 시각 이하)을 근거 시각 차례로 본다.
 *  없으면 실시간: 기록 차례대로 본다. 바뀜이 없거나 마지막 바뀜에 관찰이 없으면 null. */
export function personChange(entries: readonly ManualEntry[], clip?: FilmPosition | null, range?: {from:number; to:number}):
  { signal: ManualSignal; from: ManualState | null; to: ManualState | null } | null {
  let state: ManualState | null = null;
  let seen: readonly ManualEntry[] = entries;
  if (clip && range) {
    const nowMs = Math.round(clip.seconds * 1000);
    const own = entries.filter(e => e.observation && e.seq >= range.from && e.seq <= range.to && position(e.observation.evidence)?.url === clip.url);
    if (!own.length) return null;
    const firstSeq = own[0]!.seq;
    state = lastWhere(entries, e => e.seq < firstSeq)?.runtime.current ?? null;
    seen = own.filter(e => e.observation!.evidence.offsetMs <= nowMs)
      .sort((a, b) => a.observation!.evidence.offsetMs - b.observation!.evidence.offsetMs || a.seq - b.seq);
  }
  let change: ReturnType<typeof personChange> = null;
  for (const e of seen) {
    const next = e.runtime.current;
    if (next !== state) change = e.observation ? { signal: e.observation.signal, from: state, to: next } : null;
    state = next;
  }
  return change;
}

function position(e: Pick<ManualEvidence,"ref"|"offsetMs"> | null): FilmPosition | null {
  if (!e || !/^(?:sha256:)?[a-f0-9]{64}$/.test(e.ref) || !Number.isSafeInteger(e.offsetMs) || e.offsetMs < 0) return null;
  return {url:"/api/manual-learning/video/"+e.ref.replace(/^sha256:/,"")+".mp4",seconds:e.offsetMs/1000};
}
function entryRecording(entry?: ManualEntry) {
  if (entry?.replayBoundary) return position(entry.replayBoundary.evidence);
  const evidence = entry?.observation?.evidence;
  if (!evidence || evidence.medium === "clock") return undefined;
  return evidence.medium === "external" || evidence.medium === "video" ? position(evidence) : null;
}
function deliveryRecording(event: StoredNodeDelivery) {
  if (event.topic !== "/perception/frame" && event.topic !== "/perception/scene" && !(event.topic === "/world/state" && event.spatial && event.recording)) return undefined;
  if (event.recording !== undefined) return position(event.recording);
  return event.frame_id === null ? undefined : null;
}
export function filmClock({ latest, seekKey, point }: { latest: ManualSnapshot | null; seekKey: string | null; point: SessionPoint }) {
  return seekKey === point.key && latest ? recordingAt(latest, point) : point.playback;
}

export function recordingAt(snapshot: ManualSnapshot, point: SessionPoint) {
  if (point.key === START.key) return null;
  if (point.recording !== undefined) return point.recording;
  if (point.trace) return point.playback ?? null;
  if (point.delivery) return deliveryRecording(point.delivery) ?? null;
  return entryRecording(snapshot.entries.find(e => e.seq === point.seq)) ?? null;
}

/** A receipt keeps its own sequence. Only the picture sets a separate cursor for the historical state. */
export function historyAt(entries: ManualEntry[], point: SessionPoint, exact: boolean): {seq:number; captureMs?:number} {
  const clip = exact && !point.trace ? point.recording : point.playback;
  const captureMs = exact && !point.trace ? point.delivery?.observed_ms : point.playbackCaptureMs;
  if (!clip || captureMs === undefined) return {seq:point.seq};
  let seq = 0;
  let beforeLaterOffset:number | undefined;
  let lastPosition:FilmPosition | null | undefined;
  for (const e of entries) {
    if (e.seq > point.seq || e.atMs > captureMs) break;
    const recorded = entryRecording(e);
    if (recorded !== undefined) {
      // A different source or a rewind starts another pass through a recording.
      const rewind = recorded && lastPosition?.url === recorded.url && recorded.seconds < lastPosition.seconds;
      if (recorded?.url !== clip.url || rewind) beforeLaterOffset=undefined;
      if (recorded?.url === clip.url && recorded.seconds > clip.seconds) beforeLaterOffset ??= seq;
      lastPosition=recorded;
    }
    seq=e.seq;
  }
  return {seq:beforeLaterOffset ?? seq, captureMs};
}

export function deliveriesThrough(events: StoredNodeDelivery[], point: SessionPoint) {
  if (point.key === START.key) return [];
  return events.filter(e => (point.archiveStartSeq === undefined || e.seq >= point.archiveStartSeq) &&
    (e.seq < point.seq || (e.seq === point.seq && e.id <= (point.delivery?.id ?? point.trace?.id ?? 0))));
}

/** A clip limits bus traffic. The robot FSM keeps its last recorded value across that boundary. */
export function stateDeliveriesAt(events: StoredNodeDelivery[], through: StoredNodeDelivery[], point: SessionPoint,
  seq: number, captureMs?: number) {
  const visible = captureMs === undefined ? through : through.filter(e => e.seq <= seq && e.received_ms <= captureMs);
  const start = point.archiveStartSeq;
  if (start === undefined) return visible;
  const previous = lastWhere(events, e => e.robot_state !== undefined && e.seq < start && e.seq <= seq &&
    (captureMs === undefined || e.received_ms <= captureMs));
  return previous ? [previous, ...visible] : visible;
}

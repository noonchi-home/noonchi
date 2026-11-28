import type { ManualEntry, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";

export interface SessionPoint { key: string; seq: number; atMs: number; delivery?: StoredNodeDelivery }
export const START: SessionPoint = { key: "start", seq: 0, atMs: 0 };
export function lastWhere<T>(rows: readonly T[], matches: (row: T) => boolean) {
  for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i]!)) return rows[i];
  return undefined;
}

export function sessionTimeline(entries: ManualEntry[], events: StoredNodeDelivery[]): SessionPoint[] {
  const points: SessionPoint[] = entries.map(e => ({ key: "entry-" + e.seq, seq: e.seq, atMs: e.atMs }));
  for (const e of events) {
    if (e.seq > 0) points.push({ key: "delivery-" + e.id, seq: e.seq, atMs: e.received_ms, delivery: e });
  }
  points.sort((a, b) => a.seq - b.seq || (a.delivery?.id ?? 0) - (b.delivery?.id ?? 0));
  return [START, ...points];
}

export function recordingAt(snapshot: ManualSnapshot, point: SessionPoint) {
  const latest = lastWhere(snapshot.entries, e => e.seq <= point.seq && !!e.observation)?.observation;
  if (!latest) return null;
  const entry = lastWhere(snapshot.entries, e => e.seq <= point.seq && e.observation?.scene === latest.scene
    && /^(?:sha256:)?[a-f0-9]{64}$/.test(e.observation.evidence.ref));
  if (!entry?.observation) return null;
  const { ref, offsetMs } = entry.observation.evidence;
  const digest = ref.replace(/^sha256:/, "");
  return { url: "/api/manual-learning/video/" + digest + ".mp4", seconds: offsetMs / 1000 };
}

export function deliveriesThrough(events: StoredNodeDelivery[], point: SessionPoint) {
  return events.filter(e => e.seq > 0 && (e.seq < point.seq || (e.seq === point.seq && e.id <= (point.delivery?.id ?? 0))));
}

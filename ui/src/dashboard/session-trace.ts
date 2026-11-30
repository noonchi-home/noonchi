import type { SessionTraceRevision, TraceRow } from "../../../src/contract/trace";
import { TRACE_KEPT } from "../../../src/shared/trace";
import type { SessionPoint } from "./manual-timeline";

export function applyTraceRow(rows:Map<string,TraceRow>, row:TraceRow) {
  const old=rows.get(row.id);
  if (old && (old.rev>=row.rev || (old.state!=="pending" && row.state==="pending"))) return false;
  if (old?.state==="pending" && row.state!=="pending") rows.delete(row.id);
  rows.set(row.id,row);
  return true;
}

export function keptTraceRows(rows:Map<string,TraceRow>) {
  const stored=[...rows.values()];
  const omit=new Set(stored.filter(row=>row.state!=="pending" && !row.retained)
    .slice(0,Math.max(0,rows.size-TRACE_KEPT)).map(row=>row.id));
  return stored.filter(row=>!omit.has(row.id)).slice(-TRACE_KEPT);
}

export function recordedTraceAt(revisions: readonly SessionTraceRevision[], point: SessionPoint, startMs: number) {
  const end = point.playbackCaptureMs ?? point.atMs;
  const latest = new Map<string,TraceRow>();
  for (const revision of revisions) {
    if (revision.atMs < startMs || revision.atMs > end || revision.seq > point.seq ||
      (point.archiveStartSeq !== undefined && revision.seq < point.archiveStartSeq)) continue;
    applyTraceRow(latest,revision.row);
  }
  return keptTraceRows(latest);
}

export function latencySeconds(row: TraceRow) {
  if (row.started_ms === null || row.ended_ms === null || row.ended_ms < row.started_ms) return "—";
  return (row.ended_ms-row.started_ms)/1000+"초";
}

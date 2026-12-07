import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";
import { DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog";
import { evidenceEnglish, traceEnglish } from "./english";
import { TraceInputChips } from "./GraphChips";
import { deliveryRecording } from "./manual-timeline";
import type { SessionTraceRow } from "./session-trace";
import { traceEvent, traceName } from "./trace-names";

export function traceDetail(row: SessionTraceRow, rows: readonly TraceRow[], vacancy?: TraceRow) {
  const { evidence: ownEvidence, attempt, previous_state, timer_activity, ...ids } = row.refs;
  const cause = row.cause_id ? rows.find(r => r.id === row.cause_id) : undefined;
  const trigger = traceName(row) === "Trigger" ? row
    : row.pairedTrigger ?? (cause && (traceName(cause) === "Trigger" || cause.fsm === "check" || (vacancy && cause.fsm === "timer_end")) ? cause : undefined);
  const evidence = ownEvidence ?? trigger?.refs.evidence ?? row.viewingObservation?.refs.evidence ?? cause?.refs.evidence ?? vacancy?.refs.evidence;
  const origin = evidence?.source === "world_change" ? rows.find(r => r.id === evidence.originId && r.observation?.subject === evidence.subjectId) : undefined;
  const observation = row.observation ?? origin?.observation ?? trigger?.observation ?? cause?.observation;
  // Timer and appliance inputs identify the signal type. They contain no observed relation or attribute.
  const input = trigger?.input ?? (traceEvent(row) === "fsm_move" ? "" : row.input);
  const change = evidenceEnglish(row.viewingObservation?.input ?? input);
  const references = Object.entries(ids).filter((entry): entry is [string, string] => !!entry[1]);
  if (attempt) references.push(["attempt", `${attempt.boot} / ${attempt.homeEpoch} / ${attempt.attemptId} / ${attempt.gen}`]);
  if (row.cause_id) references.push(["cause_id", row.cause_id]);
  const prior = previous_state ?? row.previousState;
  if (prior) references.push(["Previous activity", prior]);
  if (timer_activity) references.push(["Timer activity", timer_activity]);
  const judgment = traceEnglish(row);
  if (!observation && !change && !evidence && !references.length) return null;
  return { observation, change, trigger: trigger ? traceEnglish(trigger).output : null, evidence, references,
    label: observation || change || evidence ? "Observation" : "Trace references",
    judgment: row === trigger ? judgment.name : [judgment.name, judgment.output].filter(Boolean).join(" · ") };
}

export type TraceDetail = NonNullable<ReturnType<typeof traceDetail>>;

/** Only the photo ref identifies its frame. Two deliveries of the same frame must agree on the clip. */
export function traceClip(detail: TraceDetail, deliveries: readonly StoredNodeDelivery[]) {
  const ref = detail.evidence;
  if (ref?.source !== "photo") return null;
  let clip: ReturnType<typeof deliveryRecording>;
  for (const event of deliveries) {
    if (event.frame_id !== ref.originId || event.observed_ms !== ref.observedMs) continue;
    const position = deliveryRecording(event);
    if (!position) continue;
    if (clip && (clip.url !== position.url || clip.seconds !== position.seconds)) return null;
    clip = position;
  }
  return clip ?? null;
}

export function TraceObservationDetail({ detail, clip, returnFocus }: {
  detail: TraceDetail; clip: ReturnType<typeof traceClip>; returnFocus: () => void;
}) {
  const { observation, change, evidence } = detail;
  const fields: [string, string][] = [];
  if (observation) {
    fields.push(["Subject", observation.subject], ["Change", observation.kind]);
    if (observation.state) fields.push(["State", observation.state]);
  }
  if (evidence) fields.push(["Source", evidence.source], ["Subject ID", evidence.subjectId],
    ["Observed at", `${evidence.observedMs} ms`], ["Origin ID", evidence.originId]);
  fields.push(...detail.references);
  return <DialogContent onCloseAutoFocus={e => { e.preventDefault(); returnFocus(); }}>
    <DialogTitle>{detail.label}</DialogTitle>
    <DialogDescription>{detail.judgment}</DialogDescription>
    {detail.trigger && <p>Recorded Trigger · <span>{detail.trigger}</span></p>}
    {change && <TraceInputChips input={change} />}
    {!!fields.length && <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
      {fields.map(([label, value]) => <div className="contents" key={label}>
        <dt>{label}</dt><dd className="wrap-anywhere">{value}</dd>
      </div>)}
    </dl>}
    {clip && <video aria-label="Recorded observation" className="w-full" src={`${clip.url}#t=${clip.seconds}`} controls playsInline preload="metadata" />}
  </DialogContent>;
}

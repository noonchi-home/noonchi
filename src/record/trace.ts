import type { EvidenceRef } from "../contract/assistance.js";
import type { TraceEvent, TraceMessage, TraceOutput, TracePort, TraceRefs, TraceRow, TraceState, TraceTarget } from "../contract/trace.js";
import { TRACE_KEPT } from "../shared/trace.js";
import { TRACE_LABELS, TRACE_OUTPUT, TRACE_PENDING } from "./trace-labels.js";

const LABELS = TRACE_LABELS;
export const OUTPUT = TRACE_OUTPUT;

/** refs가 빈 관찰 줄. 부를 때마다 새 활동이 되지 않게 한 지켜보기 활동에 모은다. */
const WATCH: ReadonlySet<TraceEvent> = new Set<TraceEvent>(["vlm", "person_changed", "trigger", "heard", "fsm_move"]);
const WATCH_KEY = "watch";

const id = (value: string | undefined) => value && /^[a-zA-Z0-9#._:-]{1,180}$/.test(value) ? value : undefined;
const stamp = (value: number) => Number.isFinite(value) ? value : null;
const publicEvidence = (evidence?: EvidenceRef): EvidenceRef | undefined =>
  evidence && id(evidence.source) && id(evidence.subjectId) && id(evidence.originId) && Number.isFinite(evidence.observedMs)
    ? { source: evidence.source, subjectId: evidence.subjectId, originId: evidence.originId, observedMs: evidence.observedMs } : undefined;

function publicRefs(refs: TraceRefs): TraceRefs {
  const attempt = refs.attempt;
  return {
    goal_id: id(refs.goal_id), decision_id: id(refs.decision_id), plan_id: id(refs.plan_id),
    step_id: id(refs.step_id), request_id: id(refs.request_id), object_id: id(refs.object_id),
    ...(refs.previous_state && /^[a-z_]+ (?:ongoing|done)$/.test(refs.previous_state) ? { previous_state: refs.previous_state } : {}),
    ...(id(refs.timer_activity) ? { timer_activity: refs.timer_activity } : {}),
    attempt: attempt && id(attempt.boot) && id(attempt.homeEpoch) && id(attempt.attemptId) && Number.isSafeInteger(attempt.gen)
      ? { boot: attempt.boot, homeEpoch: attempt.homeEpoch, attemptId: attempt.attemptId, gen: attempt.gen } : undefined,
    evidence: publicEvidence(refs.evidence),
  };
}

function keysOf(r: TraceRefs): string[] {
  return [
    r.goal_id && "goal:" + r.goal_id, r.plan_id && "plan:" + r.plan_id,
    r.decision_id && "decision:" + r.decision_id, r.request_id && "request:" + r.request_id,
    r.attempt && "attempt:" + r.attempt.attemptId,
  ].filter((key): key is string => !!key);
}

/** A single home owns the bounded replay and the live stream. It never feeds decisions back into the product. */
export class TraceJournal implements TracePort {
  private seq = 0;
  private activitySeq = 0;
  private closed = false;
  private readonly rows = new Map<string, TraceRow>();
  private readonly keys = new Map<string, string>();
  private readonly outputDetails = new Map<string, string>();

  constructor(readonly epoch: string, private readonly now: () => number, private readonly publish: (msg: TraceMessage) => void) {}

  snapshot(): TraceMessage {
    return { type: "trace", epoch: this.epoch, rows: [...this.rows.values()] };
  }

  start(event: TraceEvent, refs: TraceRefs = {}, atMs = this.now(), target?: TraceTarget): string {
    return this.add(event, refs, "pending", stamp(atMs), null, undefined, target)?.id ?? "";
  }

  event(event: TraceEvent, refs: TraceRefs, output: TraceOutput, causeId?: string, target?: TraceTarget): TraceRow | undefined {
    return this.add(event, refs, "done", null, output, causeId, target);
  }

  finish(id: string, state: Exclude<TraceState, "pending">, output: TraceOutput, atMs = this.now(), causeId?: string, evidence?: EvidenceRef, target?: TraceTarget): void {
    const row = this.rows.get(id);
    if (this.closed || row?.state !== "pending") return;
    const ended_ms = stamp(atMs);
    const late = target && row.event ? this.describe(row.event, row.refs, target, OUTPUT[output]) : {};
    const detail = late.output ?? this.outputDetails.get(id);
    this.outputDetails.delete(id);
    const ref = publicEvidence(evidence);
    this.save({ ...row, ...(causeId ? { cause_id: causeId } : {}), ...(ref ? { refs: { ...row.refs, evidence: ref } } : {}),
      ...(target?.fsm ? { fsm: target.fsm } : {}), ...(target?.step ? { step: target.step } : {}),
      ...(state === "done" && late.input ? { input: late.input } : {}),
      state, output: state === "done" && detail ? detail : OUTPUT[output], rev: row.rev + 1,
      ended_ms: ended_ms === null || row.started_ms === null ? ended_ms : Math.max(row.started_ms, ended_ms) });
  }

  link(from: TraceRefs, to: TraceRefs): void {
    if (this.closed) return;
    const fromRefs = publicRefs(from);
    const toRefs = publicRefs(to);
    const fromKeys = keysOf(fromRefs);
    const previous = this.find(fromKeys);
    const activity_id = this.activity(keysOf(toRefs));
    for (const [key, activity] of this.keys) if (previous && activity === previous) this.remember(key, activity_id);
    for (const key of fromKeys) this.remember(key, activity_id);
    if (!previous || previous === activity_id) return;
    const root = this.first(activity_id);
    for (const row of this.rows.values()) {
      if (row.activity_id !== previous) continue;
      this.save({ ...row, activity_id, rev: row.rev + 1, cause_id: row.cause_id ?? root?.id,
        refs: { ...row.refs, ...Object.fromEntries(Object.entries(toRefs).filter(([, value]) => value !== undefined)) } });
    }
  }

  close(): void {
    if (this.closed) return;
    for (const row of [...this.rows.values()]) {
      if (row.state === "pending") this.finish(row.id, "cancelled", "stopped");
      if (row.retained) this.release(row.id);
    }
    this.closed = true;
  }

  protected retain(event: TraceEvent, refs: TraceRefs, output: TraceOutput, target?: TraceTarget): TraceRow | undefined {
    return this.add(event, refs, "done", null, output, undefined, target, true);
  }

  protected terminal(event: TraceEvent, refs: TraceRefs, state: Exclude<TraceState, "pending">, output: TraceOutput,
    startedMs: number, endedMs: number, causeId?: string, target?: TraceTarget): TraceRow | undefined {
    return this.add(event, refs, state, stamp(startedMs), output, causeId, target, undefined, stamp(Math.max(startedMs, endedMs)));
  }

  protected release(id: string): void {
    const row = this.rows.get(id);
    if (!row?.retained) return;
    const { retained: _retained, ...rest } = row;
    this.save({ ...rest, rev: row.rev + 1 });
  }

  /** said: 그 줄의 고정 출력 글(아직 모르면 없음). 집마다 대상·자리·FSM 상태 글로 바꾼다(src/server/home/trace.ts). */
  protected describe(_event: TraceEvent, _refs: TraceRefs, _target?: TraceTarget, _said?: string): { input?: string; output?: string } {
    return {};
  }

  private add(event: TraceEvent, keys: TraceRefs, state: TraceState, started_ms: number | null, output: TraceOutput | null,
    cause_id?: string, target?: TraceTarget, retained?: true, ended_ms: number | null = null): TraceRow | undefined {
    if (this.closed) return;
    const refs = publicRefs(keys);
    const refKeys = keysOf(refs);
    const watch = refKeys.length === 0 && WATCH.has(event);
    const activity_id = this.activity(watch ? [WATCH_KEY] : refKeys);
    const [kind, name, fallback] = LABELS[event];
    const description = this.describe(event, refs, target, output ? OUTPUT[output] : undefined);
    // 지켜보기 줄끼리는 원인이 아니다: 앞 관찰 줄에 잇지 않는다.
    const parent = cause_id ?? (refs.evidence?.source === "world_change" ? refs.evidence.originId : undefined)
      ?? (watch ? undefined : this.first(activity_id, refs.request_id)?.id);
    const observation = target?.observation;
    const row = { id: this.epoch + ":" + ++this.seq, activity_id, rev: 1, ...(parent ? { cause_id: parent } : {}), ...(retained ? { retained } : {}),
      refs, event, kind, name, input: description.input ?? fallback,
      ...(target?.fsm ? { fsm: target.fsm } : {}), ...(target?.step ? { step: target.step } : {}),
      ...(observation && id(observation.subject) ? { observation: { kind: observation.kind, subject: observation.subject, state: observation.state,
        ...(Number.isFinite(observation.observed_ms) ? { observed_ms: observation.observed_ms } : {}) } } : {}),
      output: output ? description.output ?? OUTPUT[output] : kind === "EXECUTION" ? TRACE_PENDING.execution : TRACE_PENDING.other,
      started_ms, ended_ms, state };
    if (description.output && state === "pending") this.outputDetails.set(row.id, description.output);
    this.save(row);
    return row;
  }

  private first(activity: string, request?: string): TraceRow | undefined {
    if (request) {
      for (const row of this.rows.values()) if (row.kind === "TOOL" && row.refs.request_id === request) return row;
    }
    for (const row of this.rows.values()) if (row.activity_id === activity) return row;
  }

  private find(keys: readonly string[]): string | undefined {
    for (const key of keys) {
      const known = this.keys.get(key);
      if (known) return known;
    }
  }

  private activity(keys: readonly string[]): string {
    const found = this.find(keys) ?? this.epoch + ":activity-" + ++this.activitySeq;
    for (const key of keys) if (!this.keys.has(key)) this.remember(key, found);
    return found;
  }

  private remember(key: string, activity: string): void {
    this.keys.set(key, activity);
    if (this.keys.size > TRACE_KEPT * 8) this.keys.delete(this.keys.keys().next().value!);
  }

  private save(row: TraceRow): void {
    const previous = this.rows.get(row.id);
    if (row.state !== "pending" && previous?.state === "pending") this.rows.delete(row.id);
    this.rows.set(row.id, row);
    if (this.rows.size > TRACE_KEPT) {
      const ended = [...this.rows.values()].find(value => value.state !== "pending" && !value.retained);
      const evicted = ended?.id ?? this.rows.keys().next().value!;
      this.rows.delete(evicted);
      this.outputDetails.delete(evicted);
    }
    this.publish({ type: "trace", epoch: this.epoch, rows: [row] });
  }
}

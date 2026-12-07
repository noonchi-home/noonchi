import type { SessionTraceRevision, TraceRow } from "../../../src/contract/trace";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { TRACE_KEPT } from "../../../src/shared/trace";
import { TRACE_LABELS } from "../../../src/record/trace-labels";
import {
  DRINKING, evidenceLine, evidenceText, triggerText, USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_STATE_TEXT,
  USER_FSM_TRACE_OLD, USER_FSM_TRACE_ROWS, USER_FSM_TRACE_TEXT, WATCHING_TV,
} from "../../../src/brain/userfsm/labels";
import { evidenceEnglish, traceOutput } from "./english";
import { archivedFsmOperation, FSM_STATES, isFsmTrace, traceEvent, traceName, TRACE_TASKS } from "./trace-names";
import { cancelledRun, isLearnedTvOffer, type CancelCause } from "./user-fsm";
import { CLASSES, STATES } from "../../../src/world/vocab";
import type { SessionPoint } from "./manual-timeline";

const PERSON = new Set(["person_appeared", "person_gone", "person_state", "person_room"]);
/** 식탁 위·손에 있음·싱크대 안·비어 있음·음료 있음·내용물 모름. */
const CUP_STATES = new Set(["on_table", "in_hand", "in_sink", "empty", "has_contents", "contents_unknown"]);

/** 물건 id의 종류(cup_1 → cup, tv_room → tv, tv_62442cb3 → tv). */
function classOf(id: string) {
  let found: string | undefined;
  for (const key of Object.keys(CLASSES))
    if ((id === key || id.startsWith(key + "_")) && key.length > (found?.length ?? 0)) found = key;
  return found;
}

/** OBSERVATION 줄은 사용자 상태 변화, 컵 상태, 지금 판단·계획의 대상 물건 줄만 보인다.
 *  보이는 모양(불투명·속이 비침), 화면 켜짐·꺼짐, 대상이 아닌 설비·물건, 등장·사라짐은 뺀다. 구조화된 관찰이 없는 사건 줄과 다른 종류 줄은 그대로 둔다.
 *  화면 켜짐·꺼짐은 사진마다 흔들리는 답이다. 확인된 가전 전원은 「가전 상태 변화」 줄(구조화된 관찰 없음)이 보인다. */
function shownRow(row: TraceRow, targets: ReadonlySet<string>) {
  if (traceEvent(row) === "vlm") return false;
  const o = row.observation;
  if (row.kind !== "OBSERVATION" || !o) return true;
  if (PERSON.has(o.kind)) return true;
  if (o.kind !== "state" && o.kind !== "fixture" && o.kind !== "device") return false;
  if (o.state && (STATES[o.state].facet === "body" || STATES[o.state].facet === "screen")) return false;
  const kind = classOf(o.subject);
  if (kind === "cup" && o.kind === "state" && o.state && CUP_STATES.has(o.state)) return true;
  return kind !== undefined && targets.has(kind);
}

/** 실행 단계 줄: 실행 안내·활동 종료(EXECUTION), 가전·근접 도구(TOOL), 실행 전 검사·보류(GUARDRAIL). */
const RUN_KINDS: ReadonlySet<TraceRow["kind"]> = new Set(["EXECUTION", "TOOL", "GUARDRAIL"]);

const WATCH_INPUTS = new Set(["tv on", triggerText("tv on"), USER_FSM_TRACE_TEXT.viewing]);
export type SessionTraceRow = TraceRow & {
  pairedTrigger?: TraceRow;
  viewingObservation?: TraceRow;
  outputIndex?: number;
  recordedRevision?: Omit<SessionTraceRevision, "row">;
  previousState?: string;
};

/** TraceJournal numbers rows within each epoch. A retained row can sit beside a much older row after eviction. */
function consecutive(left: TraceRow, right: TraceRow) {
  const numbered = /^(.*:)(\d+)$/.exec(left.id);
  return numbered ? right.id === numbered[1] + String(Number(numbered[2]) + 1) : true;
}

function sameFrame(left: StoredNodeDelivery, right: StoredNodeDelivery) {
  if (left.session !== right.session || left.seq !== right.seq ||
      left.observed_ms === undefined || left.observed_ms !== right.observed_ms) return false;
  const frame = left.frame_id && right.frame_id ? left.frame_id === right.frame_id : undefined;
  const recording = left.recording && right.recording
    ? left.recording.ref === right.recording.ref && left.recording.offsetMs === right.recording.offsetMs : undefined;
  return frame !== false && recording !== false && (frame === true || recording === true);
}

export function sofaViewingEvidence(row: SessionTraceRow, deliveries: readonly StoredNodeDelivery[], expectedDevice?: string) {
  if (traceEvent(row) !== "trigger" || row.state !== "done" || traceOutput(row) !== "sat down(sofa)") return false;
  const seat = evidenceEnglish(row.input);
  if (!seat || !("parts" in seat) || seat.parts.relation !== "sitting_on" || seat.parts.object !== "sofa" || seat.parts.change !== "start") return false;
  const revision = row.recordedRevision;
  const photo = row.refs.evidence?.source === "photo" ? row.refs.evidence : undefined;
  if (!revision && !photo) return false;

  const [judgment, ...duplicates] = deliveries.filter(delivery => {
    const j = delivery.userfsm;
    if (delivery.topic !== "/userfsm/happened" || delivery.from !== "userfsm" || delivery.to !== "brain" ||
        j?.trigger !== "sat down(sofa)" || !j.happened.some(event => event.trigger === j.trigger)) return false;
    const evidence = evidenceText(j.evidence);
    const change = evidence && evidenceEnglish(evidenceLine(evidence));
    if (!change || !("parts" in change) || change.parts.subject !== seat.parts.subject || change.parts.relation !== seat.parts.relation ||
        change.parts.object !== seat.parts.object || change.parts.change !== seat.parts.change) return false;
    if (photo && (photo.observedMs !== delivery.observed_ms || (delivery.frame_id && photo.originId !== delivery.frame_id))) return false;
    if (!revision) return !!delivery.frame_id;
    // The judgment producer journals the trace between issuing and delivering the same event.
    return delivery.session === revision.session && delivery.seq === revision.seq && revision.id < delivery.id &&
      delivery.issued_ms <= revision.atMs && revision.atMs <= delivery.received_ms;
  });
  if (!judgment || duplicates.length) return false;
  const devices = new Set(deliveries.filter(delivery =>
    delivery.topic === "/world/tv_watching" && delivery.from === "world" && sameFrame(judgment, delivery)).map(delivery => delivery.device_id));
  return expectedDevice ? devices.has(expectedDevice) : devices.size === 1;
}

const drinking = (output: string) => output === DRINKING || output === USER_FSM_STATE_TEXT[DRINKING];
const watching = (output: string) => output === WATCHING_TV || output === USER_FSM_STATE_TEXT[WATCHING_TV];

function fsmParts(row: TraceRow) {
  const parts: { row: TraceRow; output: string; outputIndex?: number; fsm: TraceRow["fsm"] }[] = [];
  if (row.fsm || !row.output.includes(" · ")) return [{ row, output: row.output, fsm: row.fsm ?? archivedFsmOperation(row.output) }];
  for (const [outputIndex, output] of row.output.split(" · ").entries()) {
    const fsm = archivedFsmOperation(output);
    const previous = parts.at(-1);
    if (!fsm && previous) previous.output += " · " + output;
    else parts.push({ row, output, outputIndex, fsm });
  }
  return parts;
}

function decisionLines(rows: readonly TraceRow[], trigger?: TraceRow, legacyInput?: string, viewingObservation?: TraceRow): SessionTraceRow[] {
  const last = rows.at(-1);
  if (!last) return [];
  const recorded = rows.flatMap(fsmParts);
  const verified = trigger?.input === USER_FSM_TRACE_TEXT.viewing;
  const archived = WATCH_INPUTS.has(last.input) && (viewingObservation ||
    (recorded.some(part => watching(part.output)) && recorded.some(part => part.fsm === "timer_stop")));
  const oldSnapshot = ({ row, output, fsm }: (typeof recorded)[number]) => !row.fsm && fsm === "move" &&
    (row.input === output || row.refs.previous_state === output ||
      ((verified || archived) && drinking(output) && (!row.refs.previous_state || drinking(row.refs.previous_state))));
  const parts = recorded.filter(part => !oldSnapshot(part));
  const oldDrinking = recorded.some(part => oldSnapshot(part) && drinking(part.output));
  const ordered = (verified || archived) && parts.some(part => watching(part.output))
    ? [...parts.filter(part => part.fsm === "move"), ...parts.filter(part => part.fsm === "timer_stop"),
      ...parts.filter(part => part.fsm !== "move" && part.fsm !== "timer_stop")]
    : parts;
  return ordered.map(({ row, output, outputIndex, fsm }) => {
    const oldTriggerInput = Object.hasOwn(USER_FSM_TRACE_OLD, row.name) ? trigger?.output : undefined;
    return {
      ...row, name: USER_FSM_TRACE_ROWS.move, input: oldTriggerInput ?? legacyInput ?? row.input, output, outputIndex,
      ...(fsm ? { fsm } : {}),
      ...(trigger ? { pairedTrigger: trigger } : {}),
      ...(viewingObservation && (watching(output) || fsm === "timer_stop") ? { viewingObservation } : {}),
      ...(oldDrinking && watching(output) ? { previousState: DRINKING } : {}),
      ...(oldDrinking && fsm === "timer_stop" && !row.refs.timer_activity
        ? { refs: { ...row.refs, timer_activity: "drinking" } } : {}),
    };
  });
}

function decisionRows(rows: readonly SessionTraceRow[], causes: readonly CancelCause[], deliveries: readonly StoredNodeDelivery[]): SessionTraceRow[] {
  const out: SessionTraceRow[] = [];
  let trigger: TraceRow | undefined;
  let lastTrigger: TraceRow | undefined;
  let decision: TraceRow[] = [];
  let viewingObservation: TraceRow | undefined;
  const flush = () => {
    const lines = decisionLines(decision, trigger, undefined, viewingObservation);
    if (trigger) out.push(trigger);
    out.push(...lines);
    decision = [];
    trigger = undefined;
    viewingObservation = undefined;
  };
  for (const [index, row] of rows.entries()) {
    const event = traceEvent(row);
    const cancelled = cancelledRun(row, causes);
    if (cancelled) {
      flush();
      out.push({ ...row, name: USER_FSM_CANCEL_ROW.name, input: cancelled.cause?.evidence ?? "", output: USER_FSM_CANCEL_ROW.output });
      continue;
    }
    if (event === "goal" && row.output === USER_FSM_PLAN_ROW.prepared) {
      flush();
      out.push({ ...row, name: USER_FSM_PLAN_ROW.name, output: USER_FSM_PLAN_ROW.ready });
      continue;
    }
    const checkViewing = row.input === USER_FSM_TRACE_TEXT.viewing && row.fsm === "check";
    if (event === "trigger" || checkViewing) {
      flush();
      trigger = lastTrigger = row;
      const previous = rows[index - 1];
      if (row.input === USER_FSM_TRACE_TEXT.appliance && WATCH_INPUTS.has(row.output) && previous &&
        previous.activity_id === row.activity_id && consecutive(previous, row) &&
        sofaViewingEvidence(previous, deliveries, row.refs.object_id))
        viewingObservation = previous;
      continue;
    }
    if (event !== "fsm_move") { flush(); out.push(row); continue; }

    const old = Object.hasOwn(USER_FSM_TRACE_OLD, row.name);
    const previous = decision.at(-1) ?? trigger;
    if (trigger && previous && rows[index - 1]?.id === previous.id && consecutive(previous, row) &&
      (row.cause_id ? row.cause_id === trigger.id : previous.activity_id === row.activity_id && (old || row.input === trigger.output))) {
      decision.push(row);
      continue;
    }
    flush();
    const legacyInput = !row.event && !row.cause_id && lastTrigger?.activity_id === row.activity_id && (old || FSM_STATES.has(row.input))
      ? lastTrigger.output : undefined;
    out.push(...decisionLines([row], undefined, legacyInput));
  }
  flush();
  return out;
}

function fsmLine(row: SessionTraceRow, index: number, rows: readonly SessionTraceRow[]) {
  const event = traceEvent(row);
  if (RUN_KINDS.has(row.kind) && row.state === "cancelled" && event !== "activity_result") return false;
  if (row.input === USER_FSM_TRACE_TEXT.viewing && traceName(row) === "Check" &&
    rows.slice(index + 1).some(next => next.pairedTrigger?.id === row.id && next.fsm === "move" && watching(next.output))) return false;
  if (event === "device" && (row.input === "TV" || row.input === "tv")) {
    const power = traceOutput(row);
    const observed = rows.slice(index + 1, index + 3).find(next =>
      traceEvent(next) === "trigger" && next.input === USER_FSM_TRACE_TEXT.appliance &&
      traceOutput(next) === "tv " + power && (!next.refs.object_id || next.refs.object_id === row.refs.object_id));
    if (observed) return false;
  }
  return isFsmTrace(row) || RUN_KINDS.has(row.kind) || row.name === USER_FSM_PLAN_ROW.name ||
    event === "action" || event === "activity_changed" || event === "watch_end" || event === "device" ||
    event === "heard" || event === "remote_pressed" || event === "tv_evidence" || event === "replan";
}

function archivedSelections(rows: SessionTraceRow[], deliveries: readonly StoredNodeDelivery[], archiveStartMs: number) {
  const recorded = new Set(rows.filter(row => traceName(row) === "Select").flatMap(row => [row.refs.decision_id, row.refs.request_id]));
  const first = rows.find(row => row.recordedRevision)?.recordedRevision;
  const out = [...rows];
  for (const delivery of deliveries) {
    const { topic, from, message, status, task_id: task } = delivery;
    const tv = isLearnedTvOffer(delivery);
    if ((!tv && (topic !== "/brain/decision" || from !== "brain" || status !== "valid")) || !task ||
      !TRACE_TASKS.has(message) || recorded.has(task) || delivery.received_ms < archiveStartMs) continue;
    if (first && delivery.session !== first.session) continue;
    const linked = (row: SessionTraceRow) => tv ? row.refs.request_id === task : row.refs.decision_id === task;
    const step = rows.find(row => linked(row) && (tv || row.refs.step_id));
    const refs = tv ? { request_id: task, object_id: delivery.device_id ?? step?.refs.object_id } : { decision_id: task };
    const before = out.findIndex(row => row.recordedRevision
      ? row.recordedRevision.id > delivery.id
      : linked(row) || (row.started_ms ?? row.ended_ms ?? -Infinity) > delivery.received_ms);
    out.splice(before < 0 ? out.length : before, 0, {
      id: "decision:" + task, activity_id: step?.activity_id ?? "decision:" + task, rev: 1, kind: "AGENT", event: "action",
      name: TRACE_LABELS.action[1], input: "", output: message, state: "done", refs,
      started_ms: delivery.issued_ms, ended_ms: delivery.received_ms,
    });
    recorded.add(task);
  }
  return out;
}

/** The archive uses the FSM trace view from its first frame. */
export function userFsmRecord(revisions: readonly SessionTraceRevision[]) {
  return revisions.some(revision => isFsmTrace(revision.row) || revision.row.name === USER_FSM_PLAN_ROW.name);
}

export function sessionTraceRecords(rows: readonly SessionTraceRow[], targets: readonly (string | null | undefined)[] = [],
  causes: readonly CancelCause[] = [], fsmRecord = false, deliveries: readonly StoredNodeDelivery[] = [], archiveStartMs?: number) {
  if (fsmRecord || rows.some(isFsmTrace)) {
    const decisions = decisionRows(rows, causes, deliveries);
    const history = archiveStartMs === undefined ? decisions : archivedSelections(decisions, deliveries, archiveStartMs);
    return { recent: history.filter(fsmLine), history };
  }
  const kinds = new Set(targets.flatMap(id => (id && classOf(id)) || []));
  return { recent: rows.filter(row => shownRow(row, kinds)), history: rows };
}

export function recentSessionTraceRows(...args: Parameters<typeof sessionTraceRecords>) {
  return sessionTraceRecords(...args).recent;
}

export function applyTraceRow<Row extends TraceRow>(rows: Map<string, Row>, row: Row) {
  const old=rows.get(row.id);
  if (old && (old.rev>=row.rev || (old.state!=="pending" && row.state==="pending"))) return false;
  if (old?.state==="pending" && row.state!=="pending") rows.delete(row.id);
  rows.set(row.id,row);
  return true;
}

export function keptTraceRows<Row extends TraceRow>(rows: Map<string, Row>) {
  const stored=[...rows.values()];
  const omit=new Set(stored.filter(row=>row.state!=="pending" && !row.retained)
    .slice(0,Math.max(0,rows.size-TRACE_KEPT)).map(row=>row.id));
  return stored.filter(row=>!omit.has(row.id)).slice(-TRACE_KEPT);
}

/** 재생 시점까지 기록된 Agent Trace 줄. 시점이 기록 사건(노드 전달·trace 판)에 놓이면 장면 그래프·현재 판단 카드(deliveriesThrough)와 같은 사건 차례로 자른다:
 *  trace 판의 기록 시각은 근거 사진 시각보다 처리 시간(02 자리 떠남: 2.8초)만큼 늦어, 사진 시각으로 자르면 같은 화면의 Trigger·판단 줄이 빠진다. */
export function recordedTraceAt(revisions: readonly SessionTraceRevision[], point: SessionPoint, startMs: number) {
  const end = point.playbackCaptureMs ?? point.atMs;
  const at = point.delivery?.id ?? point.trace?.id;
  const later = (revision: SessionTraceRevision) => at !== undefined ? revision.seq === point.seq && revision.id > at : revision.atMs > end;
  const latest = new Map<string, SessionTraceRow>();
  for (const revision of revisions) {
    if (revision.atMs < startMs || later(revision) || revision.seq > point.seq ||
      (point.archiveStartSeq !== undefined && revision.seq < point.archiveStartSeq)) continue;
    const { row, ...recordedRevision } = revision;
    applyTraceRow(latest, { ...row, recordedRevision });
  }
  return keptTraceRows(latest);
}

import type { SessionTraceRevision, TraceRow } from "../../../src/contract/trace";
import { TRACE_KEPT } from "../../../src/shared/trace";
import { TRACE_LABELS } from "../../../src/record/trace-labels";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_TRACE_OLD, USER_FSM_TRACE_ROWS } from "../../../src/brain/userfsm/labels";
import { cancelledRun, type CancelCause } from "./user-fsm";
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
  if (row.kind === "LLM" && row.name === TRACE_LABELS.vlm[1]) return false;
  const o = row.observation;
  if (row.kind !== "OBSERVATION" || !o) return true;
  if (PERSON.has(o.kind)) return true;
  if (o.kind !== "state" && o.kind !== "fixture" && o.kind !== "device") return false;
  if (o.state && (STATES[o.state].facet === "body" || STATES[o.state].facet === "screen")) return false;
  const kind = classOf(o.subject);
  if (kind === "cup" && o.kind === "state" && o.state && CUP_STATES.has(o.state)) return true;
  return kind !== undefined && targets.has(kind);
}

/** 앞서 찍은 기록의 옛 줄 이름(FSM 이동)도 사용자 FSM 줄이다. */
const FSM_ROWS: ReadonlySet<string> = new Set([...Object.values(USER_FSM_TRACE_ROWS), ...Object.keys(USER_FSM_TRACE_OLD), USER_FSM_PLAN_ROW.name]);
/** 실행 단계 줄: 실행 안내·활동 종료(EXECUTION), 가전·근접 도구(TOOL), 실행 전 검사·보류(GUARDRAIL). */
const RUN_KINDS: ReadonlySet<TraceRow["kind"]> = new Set(["EXECUTION", "TOOL", "GUARDRAIL"]);

const TASK_TEXT: ReadonlySet<string> = new Set(Object.values(ACTION_TASKS));
export type SessionTraceRow = TraceRow & { pairedTrigger?: TraceRow };

/** TraceJournal numbers rows within each epoch. A retained row can sit beside a much older row after eviction. */
function consecutive(left: TraceRow, right: TraceRow) {
  const numbered = /^(.*:)(\d+)$/.exec(left.id);
  return numbered ? right.id === numbered[1] + String(Number(numbered[2]) + 1) : true;
}
/** 사용자 FSM 판단 줄은 Trigger 하나에 한 줄이다(대시보드 오른쪽 열 시안 「사용자 FSM 판단 | 마시기 시작 | 음수 중」, src/server/home/trace.ts userFsm):
 *  INPUT은 바로 앞 Trigger 인식 줄의 Trigger 이름, OUTPUT은 새 상태(타이머)만이다(행동은 계획 준비·TOOL 줄과 현재 판단 카드가 보인다, control 12-03).
 *  앞서 찍은 기록의 행동 글(「컵 치우기」)은 빼고, 행동만 있던 줄은 그때 상태(옛 INPUT)를 낸다.
 *  한 판단의 줄은 Trigger 인식 줄 바로 뒤에 붙어 기록된다: 사이에 다른 줄이 있으면 다른 판단이다(앞에 Trigger 줄이 없는 LLM 상태 맞추기는 INPUT 그대로).
 *  앞서 찍은 기록(이름 FSM 이동, INPUT 그때 상태, 행동 줄이 이동 줄과 따로)도 같게 보인다. */
function decisionRows(rows: readonly TraceRow[], causes: readonly CancelCause[]): SessionTraceRow[] {
  const out: SessionTraceRow[] = [];
  let trigger: TraceRow | undefined;
  // 마지막 Trigger 인식 줄(다른 줄에 끊기지 않음): 바로 앞 Trigger 줄이 없는 판단 줄(LLM 상태 맞춤)의 입력이다
  let lastTrigger: TraceRow | undefined;
  let decision = -1;
  let kept: string[] = [];
  const reset = () => { decision = -1; kept = []; };
  for (const [index, row] of rows.entries()) {
    // 취소된 활동 종료 줄 → 「명령 취소 | 원인 Trigger 근거 | 남은 단계 취소」(control 12-03)
    const cancelled = cancelledRun(row, causes);
    if (cancelled) {
      trigger = undefined; reset();
      out.push({ ...row, name: USER_FSM_CANCEL_ROW.name, input: cancelled.cause?.evidence ?? "", output: USER_FSM_CANCEL_ROW.output });
      continue;
    }
    // 취소된 실행 단계 줄(… | 중단)은 내지 않는다: 「명령 취소 | … | 남은 단계 취소」 한 줄이 말한다(control 12-03)
    if (RUN_KINDS.has(row.kind) && row.state === "cancelled") continue;
    // 미리 만든 계획이 준비된 목표 준비 줄 → 시안 「계획 준비 | 컵 치우기 | 준비됨」(그 밖의 목표 준비 줄은 사용자 FSM 흐름에서 거른다)
    if (row.name === USER_FSM_PLAN_ROW.goal && row.output === USER_FSM_PLAN_ROW.prepared) {
      trigger = undefined; reset();
      out.push({ ...row, name: USER_FSM_PLAN_ROW.name, input: USER_FSM_PLAN_ROW.task, output: USER_FSM_PLAN_ROW.ready });
      continue;
    }
    if (row.name === USER_FSM_TRACE_ROWS.trigger) { trigger = row; lastTrigger = row; reset(); out.push(row); continue; }
    if (!FSM_ROWS.has(row.name)) { trigger = undefined; reset(); out.push(row); continue; }
    const states = row.output.split(" · ").filter(o => o && !TASK_TEXT.has(o));
    // 행동만 있던 옛 줄(이름 FSM 이동, INPUT 그때 상태)은 상태가 그대로다: 그 판단에 다른 상태가 없을 때만 그 상태를 낸다
    const old = Object.hasOwn(USER_FSM_TRACE_OLD, row.name) && !states.length ? row.input : "";
    const named = { ...row, name: USER_FSM_TRACE_ROWS.move, output: states.length ? states.join(" · ") : old || row.output };
    if (!trigger) { out.push(lastTrigger ? { ...named, input: lastTrigger.output } : named); continue; }
    kept = [...kept, ...states.filter(o => !kept.includes(o))];
    const previous: SessionTraceRow = decision >= 0 ? out[decision]! : trigger;
    const paired = (decision < 0 || previous.pairedTrigger?.id === trigger.id)
      && rows[index - 1]?.id === previous.id && previous.activity_id === row.activity_id && consecutive(previous, row)
      && (Object.hasOwn(USER_FSM_TRACE_OLD, row.name) || row.input === trigger.output)
      && (!row.cause_id || row.cause_id === trigger.id);
    const merged = { ...named, input: trigger.output, output: kept.length ? kept.join(" · ") : named.output,
      ...(paired ? { pairedTrigger: trigger } : {}) };
    if (decision >= 0) out[decision] = merged;
    else { decision = out.length; out.push(merged); }
  }
  return out;
}

/** 사용자 FSM 기록: 기록된 trace 판 어디에든 사용자 FSM 줄이 있다. */
export function userFsmRecord(revisions: readonly SessionTraceRevision[]) {
  return revisions.some(revision => FSM_ROWS.has(revision.row.name));
}

/** 보일 줄(오래된 것부터). 카드는 높이에 드는 최근 줄만 그린다(SessionAgentTrace). targets는 지금 판단·실행 중 판단의 대상 id다.
 *  사용자 FSM 기록(fsmRecord)이거나 줄에 사용자 FSM 줄이 있으면 Trigger 인식·사용자 FSM 판단(Trigger 하나에 한 줄)·계획 준비·실행 단계 줄만 보인다
 *  (plans/2026-12-03-switch-to-userfsm.md W2-4, 확정 시안). 사용자 FSM 기록은 첫 Trigger 인식 줄 전의 관찰 줄도 보이지 않는다(control 12-03). */
export function recentSessionTraceRows(rows: readonly TraceRow[], targets: readonly (string | null | undefined)[] = [], causes: readonly CancelCause[] = [], fsmRecord = false): SessionTraceRow[] {
  if (fsmRecord || rows.some(row => FSM_ROWS.has(row.name))) return decisionRows(rows, causes).filter(row => FSM_ROWS.has(row.name) || RUN_KINDS.has(row.kind));
  const kinds = new Set(targets.flatMap(id => (id && classOf(id)) || []));
  return rows.filter(row => shownRow(row, kinds));
}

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

/** 재생 시점까지 기록된 Agent Trace 줄. 시점이 기록 사건(노드 전달·trace 판)에 놓이면 장면 그래프·현재 판단 카드(deliveriesThrough)와 같은 사건 차례로 자른다:
 *  trace 판의 기록 시각은 근거 사진 시각보다 처리 시간(02 자리 떠남: 2.8초)만큼 늦어, 사진 시각으로 자르면 같은 화면의 Trigger·판단 줄이 빠진다. */
export function recordedTraceAt(revisions: readonly SessionTraceRevision[], point: SessionPoint, startMs: number) {
  const end = point.playbackCaptureMs ?? point.atMs;
  const at = point.delivery?.id ?? point.trace?.id;
  const later = (revision: SessionTraceRevision) => at !== undefined ? revision.seq === point.seq && revision.id > at : revision.atMs > end;
  const latest = new Map<string,TraceRow>();
  for (const revision of revisions) {
    if (revision.atMs < startMs || later(revision) || revision.seq > point.seq ||
      (point.archiveStartSeq !== undefined && revision.seq < point.archiveStartSeq)) continue;
    applyTraceRow(latest,revision.row);
  }
  return keptTraceRows(latest);
}

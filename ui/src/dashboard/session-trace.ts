import type { SessionTraceRevision, TraceRow } from "../../../src/contract/trace";
import { TRACE_KEPT } from "../../../src/shared/trace";
import { USER_FSM_TRACE_OLD, USER_FSM_TRACE_ROWS } from "../../../src/brain/userfsm/labels";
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
  const o = row.observation;
  if (row.kind !== "OBSERVATION" || !o) return true;
  if (PERSON.has(o.kind)) return true;
  if (o.kind !== "state" && o.kind !== "fixture" && o.kind !== "device") return false;
  if (o.state && (STATES[o.state].facet === "body" || STATES[o.state].facet === "screen")) return false;
  const kind = classOf(o.subject);
  if (kind === "cup" && o.kind === "state" && o.state && CUP_STATES.has(o.state)) return true;
  return kind !== undefined && targets.has(kind);
}

/** Agent Trace 줄 수(2026-12-02 사용자 확정: 장면 그래프 카드를 더하고 세 줄). */
export const TRACE_ROWS = 3;

/** 앞서 찍은 기록의 옛 줄 이름(FSM 이동)도 사용자 FSM 줄이다. */
const FSM_ROWS: ReadonlySet<string> = new Set([...Object.values(USER_FSM_TRACE_ROWS), ...Object.keys(USER_FSM_TRACE_OLD)]);
/** 실행 단계 줄: 실행 안내·활동 종료(EXECUTION), 가전·근접 도구(TOOL), 실행 전 검사·보류(GUARDRAIL). */
const RUN_KINDS: ReadonlySet<TraceRow["kind"]> = new Set(["EXECUTION", "TOOL", "GUARDRAIL"]);

/** 거른 뒤 최근 TRACE_ROWS 줄. targets는 지금 판단·실행 중 판단의 대상 id다.
 *  사용자 FSM 줄이 있는 기록은 Trigger 인식·사용자 FSM 판단·실행 단계 줄만 보인다(plans/2026-12-03-switch-to-userfsm.md W2-4). */
export function recentSessionTraceRows(rows: readonly TraceRow[], targets: readonly (string | null | undefined)[] = []) {
  if (rows.some(row => FSM_ROWS.has(row.name))) return rows.filter(row => FSM_ROWS.has(row.name) || RUN_KINDS.has(row.kind)).slice(-TRACE_ROWS);
  const kinds = new Set(targets.flatMap(id => (id && classOf(id)) || []));
  return rows.filter(row => shownRow(row, kinds)).slice(-TRACE_ROWS);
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

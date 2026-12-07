import type { TraceEvent, TraceFsmOperation, TraceRow } from "../../../src/contract/trace";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import {
  SOFA_WATCH, USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_STATE_TEXT, USER_FSM_TRACE_OLD, USER_FSM_TRACE_TEXT, USER_FSM_TRIGGER_TEXT,
} from "../../../src/brain/userfsm/labels";
import { TRACE_LABELS } from "../../../src/record/trace-labels";

type TraceName = "Trigger" | "State" | "Select" | "Timer" | "Check" | "Move" | "Pick" | "Place" | "Do"
  | "Device" | "Ask" | "Say" | "Wait" | "Plan" | "Result" | "Cancel" | "Look" | "Unknown";

const EVENT_NAMES = {
  goal: "Plan", action: "Select", wait: "Wait", replan: "Plan", vlm: "Look", closer_vlm: "Look", observer: "Plan", planner: "Plan",
  dialog: "Check", check: "Check", closer: "Look", top: "Check", device_tool: "Device", move: "Move", pick: "Pick", place: "Place",
  work: "Do", activity_result: "Result", person_left: "Trigger", person_changed: "Trigger", object_changed: "Trigger", device: "Trigger",
  guard: "Check", remote_sent: "Device", remote_pressed: "Trigger", viewer_left: "Trigger", seat_empty: "Trigger", tv_on_seen: "Trigger",
  tv_off_run: "Do", tv_evidence: "Trigger", watch_end: "State", person_moved: "Trigger", activity_changed: "State", trigger: "Trigger", heard: "Trigger",
  fsm_move: "Unknown",
} satisfies Record<TraceEvent, TraceName>;

const FSM_NAMES = {
  move: "State", action: "Select", check: "Check", timer_start: "Timer", timer_stop: "Timer", timer_end: "Timer",
  timer_pause: "Timer", timer_resume: "Timer", timer_defer: "Timer",
} satisfies Record<TraceFsmOperation, TraceName>;

const STEP_NAMES = {
  go: "Move", do: "Do", ask: "Ask", device: "Device", wait: "Wait", say: "Say", pick: "Pick", place: "Place",
} satisfies Record<NonNullable<TraceRow["step"]>, TraceName>;

function eventKey(value: string): value is TraceEvent {
  return Object.hasOwn(EVENT_NAMES, value);
}

const EVENTS = new Map<string, TraceEvent>();
for (const event of Object.keys(TRACE_LABELS).filter(eventKey)) {
  EVENTS.set(TRACE_LABELS[event][1], event);
  EVENTS.set(event, event);
}
for (const name of Object.keys(USER_FSM_TRACE_OLD)) EVENTS.set(name, "fsm_move");
EVENTS.set(USER_FSM_PLAN_ROW.name, "goal");
EVENTS.set(USER_FSM_CANCEL_ROW.name, "activity_result");

export const traceEvent = (row: TraceRow) => row.event && eventKey(row.event) ? row.event : EVENTS.get(row.name);
export const isFsmTrace = (row: TraceRow) => traceEvent(row) === "fsm_move" || traceEvent(row) === "trigger";

export const FSM_STATES: ReadonlySet<string> = new Set(Object.entries(USER_FSM_STATE_TEXT).flat());
export const TRACE_TASKS: ReadonlySet<string> = new Set(Object.entries(ACTION_TASKS).flat());
const TIMEOUTS = new Set(["Timeout", USER_FSM_TRIGGER_TEXT.Timeout]);
const TIMER_STARTS = new Set(["Start_Timer", "타이머 시작", USER_FSM_TRACE_TEXT.timer]);
const TIMER_STOPS = new Set(["Stop_Timer", USER_FSM_TRACE_TEXT.timerStop]);
const VIEWING = new Set([SOFA_WATCH, USER_FSM_TRIGGER_TEXT[SOFA_WATCH]]);

export function archivedFsmOperation(output: string): TraceRow["fsm"] {
  const head = output.split(" · ", 1)[0] ?? "";
  if (FSM_STATES.has(head)) return "move";
  if (TRACE_TASKS.has(head)) return "action";
  if (TIMER_STARTS.has(head)) return "timer_start";
  if (TIMER_STOPS.has(head)) return "timer_stop";
  if (TIMEOUTS.has(head)) return "timer_end";
  if (VIEWING.has(head)) return "check";
}

export function traceName(row: TraceRow): TraceName {
  const event = traceEvent(row);
  if (event === "trigger" && archivedFsmOperation(row.output) === "timer_end") return "Timer";
  if (event === "trigger" && archivedFsmOperation(row.output) === "check") return "Check";
  if (event === "fsm_move") {
    const operation = row.fsm ?? archivedFsmOperation(row.output);
    if (operation === "move" && FSM_STATES.has(row.input) && row.input === row.output) return "Unknown";
    return operation ? FSM_NAMES[operation] : "Unknown";
  }
  if (event === "activity_result" && row.state === "cancelled") return "Cancel";
  if (event === "work" && row.step) return STEP_NAMES[row.step];
  if (event) return EVENT_NAMES[event];
  if (row.name === "FSM 판단") return "Check";
  if (row.kind === "EXECUTION" && row.name === ACTION_TASKS["turn off tv"]) return "Do";
  if (row.kind === "EXECUTION" && row.name === ACTION_TASKS["turn on tv"]) return "Device";
  if (row.kind === "OBSERVATION" && row.observation) return "Trigger";
  return "Unknown";
}

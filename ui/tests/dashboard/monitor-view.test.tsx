import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { ManualDecision, ManualEntry, ManualObservation, ManualSnapshot, ManualState } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { clipObservation, runningDecision } from "../../src/dashboard/monitor-view";
import { recentSessionTraceRows, userFsmRecord } from "../../src/dashboard/session-trace";
import { USER_FSM_TRACE_ROWS } from "../../../src/brain/userfsm/labels.ts";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";
import { ManualSessionPane, type SessionController } from "../../src/dashboard/ManualSessionPane";

// 04 남은 컵 정리(resident-run-aapAOk take-4-oqg2Sm)의 기록 모양: 근거 사진 시각(offsetMs)과 받은 시각(atMs)이 다르다.
// 클립 0초의 캡처 시각은 100 000 ms, 관찰은 근거 사진 뒤 1.5초에 기록된다.
const film = "44".repeat(32);
const url = "/api/manual-learning/video/" + film + ".mp4";
const CLIP_START = 100_000;
const versions = { fsm: 2, policy: 0 };
const decide = (action: ManualDecision["action"], reason: string, target = "cup_1"): ManualDecision => ({ action, reason, target, id: action });
const wait = decide("wait", "새 실행 근거 대기");
const inspect = decide("inspect_cup", "컵 내용물 미확인");
const carry = decide("carry_cup", "원래 컵이 식탁에 남고 비었음을 확인");
const runtime = (current: ManualState | null, decision: ManualDecision) => ({ current, timer: null, cup: null, tv: null, decision });

function seen(seq: number, offsetMs: number, actor: ManualObservation["actor"], signal: ManualObservation["signal"],
  current: ManualState | null, decision: ManualDecision): ManualEntry {
  const atMs = CLIP_START + offsetMs + 1500;
  return { seq, atMs, versions, runtime: runtime(current, decision),
    observation: { atMs, scene: "sha256:" + film, actor, signal, target: "cup_1", evidence: { medium: "video", ref: "sha256:" + film, offsetMs } } };
}
function exec(seq: number, atMs: number, planId: string, state: "decided" | "running" | "done", selected: number,
  current: ManualState | null, decision: ManualDecision): ManualEntry {
  return { seq, atMs, versions, runtime: runtime(current, decision),
    receipt: { kind: "execution", planId, state, text: state, selection: { seq: selected, versions } } };
}

const earlier: ManualEntry = { seq: 26, atMs: 70_000, versions, runtime: runtime(null, decide("wait", "새 실행 근거 대기", "tv_1")),
  observation: { atMs: 70_000, scene: "live:before", actor: "device", signal: "tv_off", target: "tv_1", evidence: { medium: "simulated", ref: "live:before", offsetMs: 70_000 } } };
const entries04: ManualEntry[] = [
  earlier,
  seen(27, 29_538, "resident", "drinking", "drinking", wait),
  seen(31, 38_772, "unknown", "cup_on_table", "drinking", wait),
  seen(32, 40_773, "resident", "cup_left", "drink_ended", inspect),
  exec(33, CLIP_START + 42_300, "plan:A", "decided", 32, "drink_ended", inspect),
  exec(35, CLIP_START + 47_400, "plan:A", "running", 32, "drink_ended", inspect),
  seen(38, 52_775, "unknown", "cup_contents_unknown", "drink_ended", wait),
  seen(39, 55_975, "unknown", "cup_empty", "drink_ended", carry),
  exec(40, CLIP_START + 57_500, "plan:A", "done", 32, "drink_ended", carry),
  exec(41, CLIP_START + 57_600, "plan:B", "decided", 39, "drink_ended", carry),
  exec(43, CLIP_START + 61_000, "plan:B", "running", 39, "drink_ended", carry),
  seen(47, 60_008, "performer", "cup_carried", "drink_ended", wait),
  exec(49, CLIP_START + 84_400, "plan:B", "done", 39, "drink_ended", wait),
  seen(50, 82_945, "performer", "cup_in_sink", "drink_ended", wait),
];
const upTo = (seq: number) => entries04.filter(e => e.seq <= seq);
const range = { from: 26, to: 50 };

it("로봇이 판단한 행동을 실행하는 동안은 그 판단을 현재 판단으로 둔다", () => {
  expect(runningDecision(upTo(47), "move")).toEqual(carry);
  expect(runningDecision(upTo(47), "run")).toEqual(carry);
  expect(runningDecision(upTo(38), "run")).toEqual(inspect);
  // 실행이 끝났거나 로봇이 쉬거나 지켜보면 최근 판단을 쓴다
  expect(runningDecision(upTo(47), "idle")).toBeNull();
  expect(runningDecision(upTo(47), "observe")).toBeNull();
  expect(runningDecision(upTo(49), "move")).toBeNull();
  expect(runningDecision(upTo(31), "move")).toBeNull();
});

it("지금 클립보다 앞선 다른 장면의 관찰은 판단 말에 쓰지 않는다", () => {
  expect(clipObservation(upTo(26), 26, CLIP_START)).toBeUndefined();
  expect(clipObservation(upTo(27), 26, CLIP_START)?.signal).toBe("drinking");
  // 실시간(클립 없음)은 그대로 마지막 관찰을 쓴다
  expect(clipObservation(upTo(26), 26, undefined)?.signal).toBe("tv_off");
});

const row = (id: string, observation: TraceRow["observation"], kind: TraceRow["kind"] = "OBSERVATION"): TraceRow => ({
  id, rev: 1, activity_id: "a", refs: {}, kind, name: observation?.subject === "person" ? "사용자 상태 변화" : "물건 상태 변화",
  input: "대상 관찰", output: "상태 변화 확인", started_ms: 1, ended_ms: 1, state: "done", observation,
});
const traceRows04: TraceRow[] = [
  row("person-in", { kind: "person_appeared", subject: "person" }),
  row("fridge", { kind: "fixture", subject: "refrigerator_room", state: "open" }),
  row("cup-appeared", { kind: "appeared", subject: "cup_1" }),
  row("cup-opaque", { kind: "state", subject: "cup_1", state: "opaque" }),
  row("bottle-table", { kind: "state", subject: "bottle_1", state: "on_table" }),
  row("cup-table", { kind: "state", subject: "cup_1", state: "on_table" }),
  row("cup-hand", { kind: "state", subject: "cup_1", state: "in_hand" }),
  row("cup-clear", { kind: "state", subject: "cup_1", state: "see_through" }),
  { ...row("plan", undefined, "LLM"), name: "실행 계획 작성" },
  row("person-out", { kind: "person_gone", subject: "person" }),
  { ...row("check", undefined, "GUARDRAIL"), name: "실행 전 검사" },
  row("cup-empty", { kind: "state", subject: "cup_1", state: "empty" }),
  row("cup2-gone", { kind: "gone", subject: "cup_2" }),
  row("microwave", { kind: "fixture", subject: "microwave_room", state: "not_in_use" }),
  row("sink-use", { kind: "fixture", subject: "sink_room", state: "in_use" }),
  { ...row("move", undefined, "EXECUTION"), name: "이동 안내" },
  row("cup-sink", { kind: "state", subject: "cup_1", state: "in_sink" }),
  row("cup-unknown", { kind: "state", subject: "cup_1", state: "contents_unknown" }),
  row("cup-drink", { kind: "state", subject: "cup_1", state: "has_contents" }),
  row("bottle-gone", { kind: "gone", subject: "bottle_1" }),
  row("bottle-opaque", { kind: "state", subject: "bottle_1", state: "opaque" }),
];

it("Agent Trace는 사용자 상태·컵 상태·판단 대상 줄만 남긴다(카드는 그 가운데 높이에 드는 최근 줄을 그린다, 여기서는 최근 세 줄)", () => {
  const ids = (rows: readonly TraceRow[], targets?: readonly (string | null | undefined)[]) =>
    recentSessionTraceRows(rows, targets).slice(-3).map(r => r.id);
  expect(ids(traceRows04.slice(0, 12), ["cup_1"])).toEqual(["person-out", "check", "cup-empty"]);
  expect(ids(traceRows04, ["cup_1"])).toEqual(["cup-sink", "cup-unknown", "cup-drink"]);
  expect(ids(traceRows04.slice(0, 8), ["cup_1"])).toEqual(["person-in", "cup-table", "cup-hand"]);
  // 거른 줄만 센다: 냉장고·불투명·병 줄은 세 줄 안에 들지 않는다
  expect(ids(traceRows04.slice(0, 9), ["cup_1"])).toEqual(["cup-table", "cup-hand", "plan"]);
  // 화면 켜짐·꺼짐(사진마다 흔들리는 답)은 TV가 판단 대상이어도 뺀다. 확인된 전원은 「가전 상태 변화」 줄이 보인다
  const tv = row("tv-on", { kind: "fixture", subject: "tv_room", state: "screen_on" });
  expect(ids([tv], ["tv_62442cb3"])).toEqual([]);
  expect(ids([tv], ["cup_1"])).toEqual([]);
  // 같은 종류 가전의 전원 줄(가전 상태 변화)이 있으면 화면 켜짐·꺼짐 줄은 뺀다: 같은 일을 두 줄로 말하지 않는다(02)
  // 실제 기록의 전원 줄(02 noonchi.db agent_trace): 구조화된 관찰 없이 refs.object_id에 가전 id
  const power: TraceRow = { ...row("tv-power", undefined), name: "가전 상태 변화", input: "TV", output: "켜짐", refs: { object_id: "tv_62442cb3" } };
  expect(ids([tv, power], ["tv_62442cb3"])).toEqual(["tv-power"]);
  expect(ids([power, tv], ["tv_62442cb3"])).toEqual(["tv-power"]);
  const structured = row("tv-device", { kind: "device", subject: "tv_62442cb3" });
  expect(ids([tv, structured], ["tv_62442cb3"])).toEqual(["tv-device"]);
  // 구조화된 관찰이 없는 줄(TV 시청 종료 같은 사건 줄)은 그대로 둔다
  const watchEnd = { ...row("watch-end", undefined), name: "시청 종료" };
  expect(ids([watchEnd], [])).toEqual(["watch-end"]);
});

it("사용자 FSM 줄이 있으면 Agent Trace는 Trigger 인식·사용자 FSM 판단·실행 단계(실행·도구·실행 전 검사) 줄만 보인다(W2-4 「Trigger(근거), FSM 이동, 실행 단계」)", () => {
  const ids = (rows: readonly TraceRow[]) => recentSessionTraceRows(rows, ["cup_1"]).slice(-3).map(r => r.id);
  const agent = (id: string, name: string): TraceRow => ({ ...row(id, undefined, "AGENT"), name });
  const fsm = [agent("trigger", USER_FSM_TRACE_ROWS.trigger), agent("fsm", USER_FSM_TRACE_ROWS.move)];
  const others = [row("cup-table", { kind: "state", subject: "cup_1", state: "on_table" }), row("person-in", { kind: "person_appeared", subject: "person" }),
    { ...row("fsm", undefined, "LLM"), name: "FSM 판단" }, agent("wait", "대기 판단")];
  const run = [{ ...row("move", undefined, "EXECUTION"), name: "이동 안내" }, { ...row("tool", undefined, "TOOL"), name: "끄기 실행" },
    { ...row("guard", undefined, "GUARDRAIL"), name: "실행 보류" }];
  expect(ids([...fsm, ...others])).toEqual(["trigger", "fsm"]);
  expect(ids([...fsm, ...others, ...run])).toEqual(["move", "tool", "guard"]);
  expect(ids([fsm[0]!, ...others, run[0]!, fsm[1]!])).toEqual(["trigger", "move", "fsm"]);
  // 앞서 찍은 기록의 옛 줄 이름(FSM 이동)도 사용자 FSM 줄이다
  expect(ids([fsm[0]!, agent("old", "FSM 이동"), ...others])).toEqual(["trigger", "old"]);
  // 사용자 FSM 줄이 없는 옛 기록은 예전처럼 거른다
  expect(ids(others)).toEqual(["person-in", "fsm", "wait"]);
  // 카드는 세 줄에 묶이지 않는다: 넘치지 않으면 보일 줄을 모두 그린다(남는 높이를 받는다, control 12-03)
  render(<SessionAgentTrace rows={[...fsm, ...others, ...run]} targets={["cup_1"]} />);
  expect(screen.getAllByRole("row").slice(1).map(r => r.getAttribute("data-trace-row"))).toEqual(["trigger", "fsm", "move", "tool", "guard"]);
});

it("사용자 FSM 기록은 처음부터 사용자 FSM 흐름 줄만 보인다: 첫 Trigger 인식 줄 전에 기록된 OBSERVATION 줄도 안 보인다(control 12-03, U1203t30 08 영상 5.5~9.1초)", () => {
  // U1203t30 08-1 첫 trace 줄 모양: 사람 등장 · 컵 손에 있음 · 컵 식탁 위 관찰이 첫 Trigger 인식 줄보다 먼저 기록됐다
  const early = [row("person-in", { kind: "person_appeared", subject: "person" }), row("cup-hand", { kind: "state", subject: "cup_1", state: "in_hand" }),
    row("cup-table", { kind: "state", subject: "cup_1", state: "on_table" })];
  const trigger: TraceRow = { ...row("trigger", undefined, "AGENT"), name: USER_FSM_TRACE_ROWS.trigger };
  const revisions = [...early, trigger].map((r, i) => ({ id: i + 1, seq: 1, session: "s", atMs: 1000 + i, row: r }));
  // 기록 어디에든 사용자 FSM 줄이 있으면 사용자 FSM 기록이다
  expect(userFsmRecord(revisions)).toBe(true);
  expect(userFsmRecord(revisions.slice(0, 3))).toBe(false);
  expect(recentSessionTraceRows(early, ["cup_1"], [], true)).toEqual([]);
  expect(recentSessionTraceRows([...early, trigger], ["cup_1"], [], true).map(r => r.id)).toEqual(["trigger"]);
  // 사용자 FSM 줄이 없는 옛 기록은 예전처럼 보인다
  expect(recentSessionTraceRows(early, ["cup_1"]).map(r => r.id)).toEqual(["person-in", "cup-hand", "cup-table"]);
  const view = render(<SessionAgentTrace rows={early} targets={["cup_1"]} userFsmRecord />);
  expect(screen.getAllByRole("row").slice(1).map(r => r.getAttribute("data-trace-row")).filter(Boolean)).toEqual([]);
  view.unmount();
  // 녹화 재생 칸도 세션의 사용자 FSM 기록 여부를 카드에 넘긴다
  const traced = () => within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1).map(r => r.getAttribute("data-trace-row")).filter(Boolean);
  const pane = render(<ManualSessionPane session={{ ...controller(8, 26, "idle", early), userFsmRecord: true }} />);
  expect(traced()).toEqual([]);
  pane.rerender(<ManualSessionPane session={{ ...controller(8, 26, "idle", early), userFsmRecord: false }} />);
  expect(traced()).toEqual(["person-in", "cup-hand", "cup-table"]);
});

it("Agent Trace 카드는 판단 대상을 받아 걸러진 줄만 그린다", () => {
  render(<SessionAgentTrace rows={traceRows04.slice(0, 12)} targets={["cup_1"]} />);
  const shown = screen.getAllByRole("row").slice(1).map(r => r.getAttribute("data-trace-row"));
  // 카드가 넘치지 않으면 걸러진 줄을 모두 그린다(남는 높이를 받는다)
  expect(shown).toEqual(["person-in", "cup-table", "cup-hand", "plan", "person-out", "check", "cup-empty"]);
});

function controller(seconds: number, shownSeq: number, robot: StoredNodeDelivery["robot_state"], traceRows: TraceRow[] = []): SessionController {
  const entries = upTo(shownSeq);
  const last = entries.at(-1)!;
  const snapshot = (list: ManualEntry[], at: ManualEntry): ManualSnapshot => ({
    session: "resident-run", home: "test", seq: at.seq, versions, fsm: { states: ["drinking", "drink_ended"], edges: [] },
    catalog: { states: [], signals: [], actions: [] },
    policy: { context: "cup_left_on_table", compare: ["contents", "next_activity"], priority: ["inspect_cup", "observe_next"], reconsiderOn: [] },
    runtime: at.runtime, entries: list,
  });
  const robotState: StoredNodeDelivery = { id: 1, event: "node_delivery", session: "resident-run", seq: shownSeq, from: "act", to: "robot",
    topic: "/robot/state", issued_ms: 1, received_ms: 1, message: "로봇 상태", robot_state: robot };
  return {
    latest: snapshot(entries04, entries04.at(-1)!), shown: snapshot(entries, last), seq: shownSeq,
    point: { key: "p", seq: shownSeq, atMs: CLIP_START + seconds * 1000, segment: "entry-27", archiveStartSeq: 26, playback: { url, seconds } },
    through: [], stateDeliveries: [robotState], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live: false, playing: false, error: "", traceRows, userFsmRecord: false, phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: seconds * 1000,
    clipStartMs: CLIP_START, clipRange: range, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as SessionController;
}
const person = () => within(screen.getByRole("region", { name: "현재 상태" })).getAllByRole("button")[0]!;
const said = () => screen.getByLabelText("눈치").textContent;

// 사용자 상태 카드는 사용자 FSM 판단(/userfsm/happened)을 따른다(scene-graph.test.tsx). 학습 기록만 있으면 비어 있다
it("04 확인 시각마다 현재 판단 말을 맞추고, 사용자 상태 카드는 학습 기록으로 채우지 않는다", () => {
  // 8초: 앞선 장면의 모의 기록 관찰은 말하지 않는다
  const view = render(<ManualSessionPane session={controller(8, 26, "idle")} />);
  expect(said()).not.toMatch(/모의 기록/);
  expect(person()).not.toHaveTextContent(/음수/);
  view.rerender(<ManualSessionPane session={controller(41, 31, "idle")} />);
  expect(person()).not.toHaveTextContent(/음수/);
  // 63초: 컵을 옮기는 중. FSM은 대기를 냈지만 현재 판단은 컵 정리다
  view.rerender(<ManualSessionPane session={controller(63, 47, "move", traceRows04)} />);
  expect(screen.getByRole("region", { name: "현재 판단" })).toHaveTextContent("컵 정리 시작");
  expect(said()).toBe("“컵을 옮기고 있어요.”");
  expect(said()).not.toMatch(/다른 분이|기다릴게요/);
  expect(screen.getAllByRole("row").map(r => r.getAttribute("data-trace-row"))).not.toContain("bottle-opaque");
  // 실행이 끝나면(로봇 idle) 최근 판단으로 돌아간다
  view.rerender(<ManualSessionPane session={controller(85, 50, "idle")} />);
  expect(said()).toBe("“컵을 싱크대에 놓았어요. 다음 변화를 기다릴게요.”");
});

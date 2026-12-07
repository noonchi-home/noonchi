import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TraceRow } from "../../../src/contract/trace";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";

const trigger: TraceRow = { id: "run:1", activity_id: "watch", rev: 1, refs: {}, kind: "AGENT", name: "Trigger 인식",
  input: "사람 앉아 있다 의자 끝", output: "자리 떠남(의자)", started_ms: null, ended_ms: null, state: "done" };
const move: TraceRow = { ...trigger, id: "run:2", name: "FSM 이동", input: "음수 중", output: "타이머 시작 · 10초" };
const judgment: TraceRow = { ...move, name: "행동 선택", input: "", output: "" };
const observation: TraceRow = { ...trigger, kind: "OBSERVATION", name: "사용자 상태 변화", observation: { kind: "person_gone", subject: "resident" } };
const button = (name: RegExp) => screen.getByRole("button", { name });

it("opens the recorded 08 seat observation from the Trigger or its FSM decision, including from the keyboard", async () => {
  const user = userEvent.setup();
  // 08-6, stored events 504/505: trace rows 21/22 share activity-1.
  const seat = { ...trigger, id: "run:21", activity_id: "activity-1", input: "사람1 앉아 있다 의자1 끝" };
  const timer = { ...move, id: "run:22", activity_id: seat.activity_id, name: "사용자 FSM 판단", input: seat.output };
  render(<SessionAgentTrace rows={[seat, timer]} />);
  for (const name of [/Trigger/i, /^Timer .*Start_Timer/i]) {
    const opener = button(name);
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: /observation/i });
    for (const text of ["person", "sitting_on", "chair", "end", "left seat(chair)"])
      expect(within(dialog).getByText(text)).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  }
});

it("closes trace details before full history and returns focus to the originating row", async () => {
  const user = userEvent.setup();
  const filler: TraceRow[] = Array.from({ length: 9 }, (_, i) => ({ ...judgment, id: `fill:${i}`, kind: "EXECUTION" }));
  const view = render(<SessionAgentTrace history="replay" rows={[trigger, move, ...filler]} />);
  await user.click(screen.getByRole("button", { name: "전체 기록" }));
  const history = screen.getByRole("dialog", { name: "Agent Trace 전체 기록" });
  const opener = within(history).getByRole("button", { name: /^Timer .*Start_Timer/ });
  await user.click(opener);
  expect(screen.getByRole("dialog", { name: "Observation" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Observation" })).toBeNull();
  expect(history).toBeVisible();
  expect(opener).toHaveFocus();

  await user.keyboard("{Enter}");
  view.rerender(<SessionAgentTrace history="replay" rows={filler} />);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Observation" })).toBeNull();
  expect(history.contains(document.activeElement)).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "전체 기록" })).toHaveFocus();
});

it("keeps the selected observation while playback advances and returns focus to the trace when its row has gone", async () => {
  const user = userEvent.setup();
  const view = render(<SessionAgentTrace rows={[trigger, move]} />);
  await user.click(screen.getByRole("cell", { name: /Start_Timer/ }));
  view.rerender(<SessionAgentTrace rows={[{ ...trigger, id: "run:8", input: "사람 장소 안 보임", output: "사람 사라짐" }]} />);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("chair")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "닫기" }));
  expect(screen.getByRole("region", { name: "Agent Trace" })).toHaveFocus();
});

it("does not offer an old Trigger observation for an alignment, missing trace interval or evidence-free Trigger", () => {
  const hidden = { ...judgment, id: "run:3", kind: "LLM" as const, name: "VLM 장면 해석" };
  const view = render(<SessionAgentTrace rows={[trigger, hidden, { ...move, id: "run:4" }]} />);
  expect(screen.getAllByRole("row")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /^Timer .*Start_Timer/ })).toBeNull();
  view.rerender(<SessionAgentTrace rows={[trigger, { ...move, id: "run:6" }]} />);
  expect(screen.queryByRole("button", { name: /^Timer .*Start_Timer/ })).toBeNull();
  view.rerender(<SessionAgentTrace rows={[trigger, { ...move, activity_id: "other-run" }]} />);
  expect(screen.queryByRole("button", { name: /^Timer .*Start_Timer/ })).toBeNull();
  view.rerender(<SessionAgentTrace rows={[{ ...trigger, input: "판단 글" }, move]} />);
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});

it("keeps recurring VLM scene reads out of a legacy trace while letting a judgment open its explicit evidence", async () => {
  const user = userEvent.setup();
  const read: TraceRow = { ...judgment, id: "read-1", name: "VLM 장면 해석", kind: "LLM",
    refs: { evidence: { source: "photo", originId: "frame-1", subjectId: "cup_1", observedMs: 9000 } } };
  render(<SessionAgentTrace rows={[read, { ...read, id: "read-2", refs: {} }, { ...judgment, cause_id: read.id }]} />);
  expect(screen.getAllByRole("row")).toHaveLength(2);
  await user.click(button(/^Select ?/));
  expect(screen.getByRole("dialog")).toHaveTextContent("frame-1");
});

it("opens structured observations and follows the exact world-change origin even outside the eight visible rows", async () => {
  const user = userEvent.setup();
  const evidence = { source: "world_change", originId: observation.id, subjectId: "resident", observedMs: 34123 };
  const rows = [observation, ...Array.from({ length: 8 }, (_, i) => ({ ...judgment, id: "fill" + i })),
    { ...judgment, refs: { evidence, decision_id: "decision-08" } }];
  const view = render(<SessionAgentTrace rows={[observation]} />);
  await user.click(button(/^Trigger .*person_gone/));
  expect(screen.getByRole("dialog")).toHaveTextContent("person_gone");
  await user.keyboard("{Escape}");
  view.rerender(<SessionAgentTrace rows={rows} />);
  expect(screen.queryByText("person_gone")).toBeNull();
  await user.click(button(/^Select ?/));
  const dialog = screen.getByRole("dialog");
  for (const detail of ["world_change", "resident", "person_gone", "34123", "decision-08"])
    expect(dialog).toHaveTextContent(detail);
});

it("shows a photo reference with its recorded clip only when frame ID and capture time both match", async () => {
  const user = userEvent.setup();
  const row = { ...judgment, refs: { evidence: { source: "photo", originId: "f8", subjectId: "cup_2", observedMs: 34123 } } };
  const ref = "a".repeat(64);
  const frame: StoredNodeDelivery = { id: 1, event: "node_delivery", session: "08", seq: 1, from: "perception", to: "world",
    topic: "/perception/scene", scene_kind: "frame", message: "", issued_ms: 34123, received_ms: 34124, observed_ms: 34123, frame_id: "f8",
    recording: { ref, offsetMs: 34000 } };
  const others = [{ ...frame, frame_id: "other" }, { ...frame, observed_ms: 34124 }];
  const view = render(<SessionAgentTrace rows={[row]} deliveries={others} />);
  await user.click(button(/^Select ?/));
  expect(screen.getByRole("dialog")).toHaveTextContent("f8");
  expect(screen.getByRole("dialog").querySelector("video")).toBeNull();
  await user.keyboard("{Escape}");
  view.rerender(<SessionAgentTrace rows={[row]} deliveries={[...others, frame]} />);
  await user.click(button(/^Select ?/));
  expect(screen.getByRole("dialog").querySelector("video")).toHaveAttribute("src", "/api/manual-learning/video/" + ref + ".mp4#t=34");
});

it("opens a modern FSM decision's paired Trigger reference when there is no relation text", async () => {
  const user = userEvent.setup();
  const evidence = { source: "photo", originId: "recorded-frame", subjectId: "cup_1", observedMs: 41000 };
  const current = { ...move, name: "사용자 FSM 판단", input: trigger.output };
  render(<SessionAgentTrace rows={[{ ...trigger, input: "판단 글", refs: { evidence } }, current]} />);
  await user.click(button(/^Timer .*Start_Timer/));
  const dialog = screen.getByRole("dialog");
  for (const text of ["left seat(chair)", "recorded-frame", "cup_1", "41000"]) expect(dialog).toHaveTextContent(text);
});

it("identifies a reference-only row and does not present its object ID as an observed change", async () => {
  const user = userEvent.setup();
  render(<SessionAgentTrace rows={[{ ...judgment, refs: { object_id: "cup_5" } }]} />);
  await user.click(button(/^Select ?/));
  const dialog = screen.getByRole("dialog", { name: /references/i });
  expect(dialog).toHaveTextContent("cup_5");
  expect(within(dialog).queryByText("Change")).toBeNull();
});

it("opens the recorded relation shown for a cancellation even when the execution has no separate reference", async () => {
  const user = userEvent.setup();
  const cancelled: TraceRow = { ...judgment, name: "활동 종료", kind: "EXECUTION", input: "", output: "활동 취소",
    state: "cancelled", started_ms: 500, ended_ms: 700 };
  render(<SessionAgentTrace rows={[cancelled]} userFsmRecord causes={[
    { receivedMs: 600, kind: "sat_down", evidence: "사람1 앉아 있다 의자1 시작" },
  ]} />);
  await user.click(button(/Cancel/));
  const dialog = screen.getByRole("dialog");
  for (const text of ["person", "sitting_on", "chair", "start"]) expect(within(dialog).getByText(text)).toBeVisible();
});

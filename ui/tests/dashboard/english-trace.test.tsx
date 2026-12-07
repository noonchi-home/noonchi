// 오른쪽 열 Agent Trace는 코드 원래 이름이다.
// 기록에는 한국어로 저장돼 있으니(서버 글은 그대로) 화면이 같은 표를 거꾸로 읽는다. 실제 기록 39판(02·04·08·09)의 모든 줄 글이 한국어 없이 보인다.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";

type Stored = Pick<TraceRow, "kind" | "name" | "input" | "output" | "state" | "observation">;
const { rows } = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/trace-rows-1203.json"), "utf8")) as { rows: Stored[] };
const hangul = /[가-힣]/;

it("실제 기록의 모든 Agent Trace 줄(관찰·실행·도구·LLM 포함)은 NAME·INPUT·OUTPUT 칸에 한국어가 없다", () => {
  expect(rows.length).toBeGreaterThan(100);
  const shown: string[][] = [];
  const view = render(<SessionAgentTrace rows={[]} />);
  rows.forEach((row, i) => {
    view.rerender(<SessionAgentTrace rows={[{ ...row, id: "r" + i, activity_id: "a" + i, rev: 1, refs: {}, started_ms: 1, ended_ms: 2 }]} />);
    const lines = [...view.container.querySelectorAll("tbody tr")];
    shown.push(...lines.map(line => [...line.querySelectorAll("td")].map(td => td.textContent ?? "")));
    for (const line of lines) {
      const input = line.querySelectorAll("td")[1];
      if (input && input.textContent !== "—") expect(input.querySelector('[data-slot="status"]'), row.input).toBeTruthy();
    }
  });
  // 숨긴 사건은 같은 표의 빈 상태로 표시된다.
  expect(shown).toHaveLength(rows.length);
  expect(shown.filter(cells => cells.some(text => hangul.test(text)))).toEqual([]);
  expect(shown.filter(cells => cells.length === 3 && !/^[A-Z][a-z]+$/.test(cells[0] ?? ""))).toEqual([]);
});

it("uses one-word names for recorded actions, confirmed signals and internal timer expiry in full history", () => {
  const base = { activity_id: "a", rev: 1, refs: {}, started_ms: 1, ended_ms: 2, state: "done" as const };
  const trace: TraceRow[] = [
    { ...base, id: "look", kind: "LLM", event: "vlm", name: "VLM 장면 해석", input: "카메라 프레임", output: "응답 받음" },
    { ...base, id: "tv", kind: "OBSERVATION", event: "tv_evidence", name: "시청 근거", input: "카메라", output: "TV 시청 확인" },
    { ...base, id: "user", kind: "OBSERVATION", event: "heard", name: "사용자 발화", input: "음성", output: "발화 감지" },
    { ...base, id: "device", kind: "OBSERVATION", event: "device", name: "가전 상태 변화", input: "조명", output: "켜짐" },
    { ...base, id: "off", kind: "TOOL", event: "tv_off_run", name: "끄기 실행", input: "TV · 끄기", output: "명령 수신" },
    { ...base, id: "power", kind: "OBSERVATION", event: "device", name: "가전 상태 변화", input: "TV", output: "꺼짐" },
    { ...base, id: "timer", kind: "AGENT", event: "fsm_move", fsm: "timer_end", name: "사용자 FSM 판단", input: "식사",
      output: "타이머 끝남", refs: { timer_activity: "drinking" } },
    { ...base, id: "ask", kind: "EXECUTION", event: "work", step: "ask", name: "수행 안내", input: "사용자 요청", output: "답변 확인" },
    { ...base, id: "say", kind: "EXECUTION", event: "work", step: "say", name: "수행 안내", input: "사용자 요청", output: "알림 전송" },
    { ...base, id: "wait", kind: "EXECUTION", event: "work", step: "wait", name: "수행 안내", input: "현재 단계", output: "대기 조건 충족" },
  ];
  render(<SessionAgentTrace rows={trace} history="replay" />);
  expect(screen.queryByRole("cell", { name: "Look" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "전체 기록" }));
  const history = within(screen.getByRole("dialog", { name: "Agent Trace 전체 기록" }));
  expect(history.getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent)))
    .toEqual([
      ["Look", "camera frame", "model_answer"], ["Trigger", "camera", "viewer_watching"], ["Trigger", "speech", "speech_heard"],
      ["Trigger", "light", "on"], ["Do", "tv · turn off", "command_received"], ["Trigger", "tv", "off"], ["Timer", "drinking", "Timeout"], ["Ask", "user request", "question_answered"],
      ["Say", "user request", "notice_sent"], ["Wait", "current step", "condition_met"],
    ]);
});

it("keeps typed arguments, exact referenced objects and unrecognized recorded text in their own chips", () => {
  const inputs = ["컵 치우기 · 컵 1 · 주방·식당 싱크대", "TV", "선택 행동 · 집 상태", "legacy note about 컵", "memo.extra → 안 보임", ""];
  const trace: TraceRow[] = inputs.map((input, i) => ({ id: String(i), activity_id: "a", rev: 1, refs: i === 1 ? { object_id: "tv_beef" } : {},
    kind: "EXECUTION", name: "activity_result", input, output: "done", started_ms: 1, ended_ms: 2, state: "done" }));
  const view = render(<SessionAgentTrace rows={trace} />);
  const cells = [...view.container.querySelectorAll("tbody td:nth-child(2)")];
  const tokens = (index: number) => [...cells[index]!.querySelectorAll<HTMLElement>("[data-trace-token]")].map(el => [el.dataset.traceToken, el.textContent]);
  expect(tokens(0)).toEqual([["action", "clear cup"], ["entity", "cup_1"], ["entity", "sink"]]);
  expect(tokens(1)).toEqual([["entity", "tv_beef"]]);
  expect(tokens(2)).toEqual([["argument", "chosen action"], ["argument", "home state"]]);
  expect(tokens(3)).toEqual([["literal", inputs[3]]]);
  expect(tokens(4)).toEqual([["literal", inputs[4]]]);
  expect(cells[5]).toHaveTextContent(/^—$/);
});

it("shows the empty viewing area input only for Select linked to that recorded trigger", () => {
  const base = { activity_id: "a", rev: 1, refs: { request_id: "request", object_id: "tv_1" },
    started_ms: 1, ended_ms: 2, state: "done" as const };
  const empty: TraceRow = { ...base, id: "vacancy", kind: "OBSERVATION", event: "tv_evidence",
    name: "시청 근거", input: "카메라", output: "시청 자리 비어 있음" };
  const select: TraceRow = { ...base, id: "selection", kind: "AGENT", event: "fsm_move", fsm: "action", cause_id: empty.id,
    name: "사용자 FSM 판단", input: "자리 떠남(소파)", output: "TV 끄기", started_ms: 3, ended_ms: 3 };
  const view = render(<SessionAgentTrace rows={[empty, select]} />);
  const tokens = () => [...screen.getByRole("row", { name: /^Select/ }).querySelectorAll("[data-trace-token]")]
    .map(el => el.textContent);
  expect(tokens()).toEqual(["left seat(sofa)", "viewing_area_empty"]);
  for (const rows of [[select], [select, empty], [empty, { ...select, cause_id: undefined }],
    [empty, { ...select, refs: { ...base.refs, request_id: "other" } }],
    [empty, { ...select, refs: { ...base.refs, object_id: "tv_other" } }]]) {
    view.rerender(<SessionAgentTrace rows={rows} />);
    expect(tokens()).toEqual(["left seat(sofa)"]);
  }
  view.rerender(<SessionAgentTrace rows={[empty, { ...select, input: "자리 떠남(소파) · viewing_area_empty" }]} />);
  expect(tokens()).toEqual(["left seat(sofa)", "viewing_area_empty"]);
});

it("shows the registered TV and vacancy evidence on the selection linked to its Timeout", () => {
  const base = { activity_id: "a", rev: 1, started_ms: 1, ended_ms: 2, state: "done" as const };
  const evidence = { source: "photo", subjectId: "tv_1", originId: "vacancy-frame", observedMs: 1 } as const;
  const empty: TraceRow = { ...base, id: "vacancy", kind: "OBSERVATION", event: "tv_evidence",
    name: "시청 근거", input: "카메라", output: "시청 자리 비어 있음", refs: { evidence, object_id: "tv_1" } };
  const timeout: TraceRow = { ...base, id: "timeout", kind: "AGENT", event: "fsm_move", fsm: "timer_end",
    name: "사용자 FSM 판단", input: "TV 시청 중", output: "Timeout", cause_id: empty.id, refs: { object_id: "tv_1", timer_activity: "watching_tv" } };
  const select: TraceRow = { ...base, id: "selection", kind: "AGENT", event: "fsm_move", fsm: "action",
    name: "사용자 FSM 판단", input: "타이머 끝남", output: "TV 끄기", cause_id: timeout.id, refs: { request_id: "request", object_id: "tv_1" } };
  const view = render(<SessionAgentTrace rows={[empty, timeout, select]} />);
  expect([...screen.getByRole("row", { name: /^Timer/ }).querySelectorAll("[data-trace-token]")].map(el => el.textContent))
    .toEqual(["tv_viewing_area", "watching_tv"]);
  const tokens = () => [...screen.getByRole("row", { name: /^Select/ }).querySelectorAll("[data-trace-token]")].map(el => el.textContent);
  expect(tokens()).toEqual(["Timeout", "viewing_area_empty", "tv_1"]);
  fireEvent.click(screen.getByRole("button", { name: "Select · turn off tv · Observation" }));
  const detail = screen.getByRole("dialog", { name: "Observation" });
  expect(detail).toHaveTextContent("Origin IDvacancy-frame");
  expect(detail).toHaveTextContent("cause_idtimeout");
  fireEvent.keyDown(detail, { key: "Escape" });
  view.rerender(<SessionAgentTrace rows={[empty, { ...timeout, refs: { ...timeout.refs, object_id: "tv_other" } }, select]} />);
  expect(tokens()).toEqual(["Timeout"]);
});

it("shows the published Ask and Say reasons and registered choices in English", () => {
  const base = { activity_id: "phone", rev: 1, refs: {}, kind: "EXECUTION", event: "work", name: "수행 안내",
    started_ms: 1, ended_ms: 2, state: "done" } as const;
  const rows: TraceRow[] = [
    { ...base, id: "retry", step: "ask", input: "단계 시간 초과 · 계속 / 그만", output: "계속" },
    { ...base, id: "leftover", step: "ask", input: "컵에 남은 음료 · 치워 주세요 / 그대로 둬요", output: "그대로 둬요" },
    { ...base, id: "timer", step: "say", input: "타이머 대기", output: "알림 전송" },
    { ...base, id: "completion", step: "say", input: "활동 완료", output: "알림 전송" },
  ];
  render(<SessionAgentTrace rows={rows} />);
  expect(screen.getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent))).toEqual([
    ["Ask", "step timeout · continue / stop", "continue"],
    ["Ask", "leftover drink · clear / keep", "keep"],
    ["Say", "timer wait", "notice_sent"],
    ["Say", "activity complete", "notice_sent"],
  ]);
});

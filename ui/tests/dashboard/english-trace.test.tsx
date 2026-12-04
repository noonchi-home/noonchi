// 오른쪽 열 Agent Trace는 코드 원래 이름이다(사용자 12-03 「원래 영어면 그냥 원래대로 영어로 출력해버려」).
// 기록에는 한국어로 저장돼 있으니(서버 글은 그대로) 화면이 같은 표를 거꾸로 읽는다. 실제 기록 39판(02·04·08·09)의 모든 줄 글이 한국어 없이 보인다.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";

type Stored = Pick<TraceRow, "kind" | "name" | "input" | "output" | "state" | "observation">;
const { rows } = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/trace-rows-1203.json"), "utf8")) as { rows: Stored[] };
const hangul = /[가-힣]/;

it("실제 기록의 모든 Agent Trace 줄(관찰·실행·도구·LLM 포함)은 KIND·NAME·INPUT·OUTPUT 칸에 한국어가 없다", () => {
  expect(rows.length).toBeGreaterThan(100);
  const shown: string[][] = [];
  rows.forEach((row, i) => {
    render(<SessionAgentTrace rows={[{ ...row, id: "r" + i, activity_id: "a" + i, rev: 1, refs: {}, started_ms: 1, ended_ms: 2 }]} />);
    const lines = within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
    shown.push(...lines.map(line => [...line.querySelectorAll("td")].map(td => td.textContent ?? "")));
    cleanup();
  });
  // 줄마다 보인다(숨는 줄이 없어 모든 글을 본다)
  expect(shown).toHaveLength(rows.length);
  expect(shown.filter(cells => cells.some(text => hangul.test(text)))).toEqual([]);
});

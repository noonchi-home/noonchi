import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TraceRow } from "../../../src/contract/trace";
import { GraphChips } from "./GraphChips";
import { Item } from "../components/ui/item";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { recentSessionTraceRows } from "./session-trace";
import type { CancelCause } from "./user-fsm";
import { EN, traceEnglish } from "./english";
import { WORDS } from "./words";

/** 줄 글은 코드 원래 이름이다(사용자 12-03 「원래 영어면 그냥 원래대로 영어로」): 이름은 사건 키, 입력은 근거 칩·낱말, 출력은 출력 키·상태·Trigger 이름.
 *  기록된 한국어 글은 같은 표를 거꾸로 읽는다(english.ts). 관찰 줄은 대상 id와 상태 키, 출력이 없으면 줄 상태 키. */
function TraceLine({ row, latest }: { row: TraceRow; latest: boolean }) {
  const observation = row.kind === "OBSERVATION" && row.state === "done" ? row.observation : undefined;
  const english = traceEnglish(row);
  const input = observation?.subject ?? english.input;
  const output = (observation && (observation.state ?? observation.kind)) || english.output || row.state;
  return <TableRow data-trace-row={row.id} data-trace-state={row.state} aria-current={latest || undefined}>
    <td>{row.kind}</td><td>{english.name}</td>
    <td>{typeof input === "string" ? input : input && "parts" in input ? <GraphChips {...input.parts} /> : input?.text || "—"}</td>
    <td title={row.state}>{output}</td>
  </TableRow>;
}

const TRACE_COLUMNS = ["KIND", "NAME", "INPUT", "OUTPUT"] as const;
const MAX_VISIBLE_ROWS = 8;

export function SessionAgentTrace({ rows, targets, causes, userFsmRecord = false }: { rows: readonly TraceRow[]; targets?: readonly (string | null | undefined)[]; causes?: readonly CancelCause[]; userFsmRecord?: boolean }) {
  const recent = recentSessionTraceRows(rows, targets, causes, userFsmRecord).slice(-MAX_VISIBLE_ROWS);
  const title = WORDS.manual.traceTitle;
  const card = useRef<HTMLElement>(null);
  const [size, setSize] = useState(0);
  const key = recent.map(row => `${row.id}:${row.rev}`).join("|") + "#" + size;
  const [fit, setFit] = useState({ key, drop: 0 });
  const drop = fit.key === key ? fit.drop : 0;
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || el.scrollHeight <= el.clientHeight || drop >= recent.length - 1) return;
    const lines = [...el.querySelectorAll("tbody > tr")];
    let over = el.scrollHeight - el.clientHeight, more = 0;
    while (more < lines.length - 1 && over > 0) over -= lines[more++]!.getBoundingClientRect().height;
    setFit({ key, drop: Math.min(drop + Math.max(more, 1), recent.length - 1) });
  });
  useEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setSize(n => n + 1));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const shown = recent.slice(drop);
  return <Item asChild variant="monitor" aria-label={title} className="monitor-agent-trace">
    <section ref={card}>
      <h2>{title}</h2>
      <Table className="monitor-trace-table" aria-label={title} tabIndex={shown.length === 1 ? 0 : undefined}>
        {/* 열 너비는 확정 시안 비율로 고정이다(monitor-mascot.css data-trace-col): 줄 글이 바뀌어도 칸이 흔들리지 않는다 */}
        <colgroup>{TRACE_COLUMNS.map(name => <col key={name} data-trace-col={name} />)}</colgroup>
        <TableHeader><TableRow>{TRACE_COLUMNS.map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
        <TableBody>{shown.length
          ? shown.map((row, index) => <TraceLine key={row.id} row={row} latest={index === shown.length - 1} />)
          : <TableRow><td colSpan={4}>{EN.noTrace}</td></TableRow>}
        </TableBody>
      </Table>
    </section>
  </Item>;
}

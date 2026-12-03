import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { TraceRow } from "../../../src/contract/trace";
import type { WorldChangeKind } from "../../../src/contract/world";
import { CLASSES, STATES } from "../../../src/world/vocab";
import { evidenceParts, storedAttributeLine } from "../../../src/brain/userfsm/labels";
import { GraphChips } from "./GraphChips";
import { Item } from "../components/ui/item";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { recentSessionTraceRows, TRACE_ROWS } from "./session-trace";
import type { CancelCause } from "./user-fsm";
import { WORDS } from "./words";

const changes: Partial<Record<WorldChangeKind, string>> = {
  appeared: "대상 등장", gone: "대상 사라짐", out_of_view: "시야에서 벗어남", back_in_view: "시야에 다시 들어옴",
  person_appeared: "사람 보임", person_gone: "사람 안 보임", person_room: "사람의 방 이동",
};

const statuses: Record<TraceRow["state"], string> = {
  pending: "진행 중", done: "완료", failed: "실패", cancelled: "취소",
};

function targetLabel(id: string) {
  for (const [key, entry] of Object.entries(CLASSES)) {
    if (id === key) return entry.label;
    if (!id.startsWith(key + "_")) continue;
    const suffix = id.slice(key.length + 1);
    if (/^\d+$/.test(suffix)) return `${entry.label} ${suffix}`;
    if (entry.role === "fixture" && suffix) return entry.label;
  }
}

/** Agent Trace는 컵 번호(물건 id 뒤 숫자)를 말하지 않는다(2026-12-01 사용자 결정): 「컵 4」 → 「컵」. */
const withoutCupNumber = (text: string) => text.replace(/컵 \d+/g, "컵");

function TraceLine({ row, latest }: { row: TraceRow; latest: boolean }) {
  const observation = row.kind === "OBSERVATION" && row.state === "done" ? row.observation : undefined;
  const subject = observation && targetLabel(observation.subject);
  const observed = observation?.state ? STATES[observation.state].label : observation && changes[observation.kind];
  const output = observed || row.output || statuses[row.state];
  // 관계 근거 줄(「사람 입에 대고 있다 컵2 시작」)은 장면 그래프 카드와 같은 칩 셋 + 시작/끝 표로 보인다
  const graph = !subject && row.input ? evidenceParts(row.input) : null;
  return <TableRow data-trace-row={row.id} data-trace-state={row.state} aria-current={latest || undefined}>
    <td>{row.kind}</td><td>{row.name}</td>
    <td>{graph ? <GraphChips {...graph} /> : withoutCupNumber(subject || (row.input && storedAttributeLine(row.input)) || row.input || "—")}</td>
    <td title={statuses[row.state]}>{withoutCupNumber(output)}</td>
  </TableRow>;
}

const TRACE_COLUMNS = ["KIND", "NAME", "INPUT", "OUTPUT"] as const;

export function SessionAgentTrace({ rows, targets, causes }: { rows: readonly TraceRow[]; targets?: readonly (string | null | undefined)[]; causes?: readonly CancelCause[] }) {
  const recent = recentSessionTraceRows(rows, targets, causes);
  const title = WORDS.manual.traceTitle;
  // 카드는 열의 남는 높이를 받는다(확정 시안, control 12-03). 칸 글은 한 줄이다(monitor-mascot.css).
  // 보일 줄을 모두 그린 뒤 카드를 넘치면 넘친 높이만큼 가장 오래된 줄부터 한 번에 뺀다. 최신 줄은 남긴다. 줄이나 카드 높이가 바뀌면 다시 잰다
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
    let height = el.clientHeight;
    const watch = new ResizeObserver(() => {
      if (el.clientHeight !== height) { height = el.clientHeight; setSize(n => n + 1); }
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const shown = recent.slice(drop);
  // 카드 최소 높이는 TRACE_ROWS 칩 줄이다(monitor-mascot.css --trace-rows)
  return <Item asChild variant="monitor" aria-label={title} className="monitor-agent-trace"
    style={{ "--trace-rows": TRACE_ROWS } as CSSProperties}>
    <section ref={card}>
      <h2>{title}</h2>
      <Table className="monitor-trace-table" aria-label={title}>
        {/* 열 너비는 확정 시안 비율로 고정이다(monitor-mascot.css data-trace-col): 줄 글이 바뀌어도 칸이 흔들리지 않는다 */}
        <colgroup>{TRACE_COLUMNS.map(name => <col key={name} data-trace-col={name} />)}</colgroup>
        <TableHeader><TableRow>{TRACE_COLUMNS.map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
        <TableBody>{shown.length
          ? shown.map((row, index) => <TraceLine key={row.id} row={row} latest={index === shown.length - 1} />)
          : <TableRow><td colSpan={4}>{WORDS.manual.noTrace}</td></TableRow>}
        </TableBody>
      </Table>
    </section>
  </Item>;
}

import type { TraceRow } from "../../../src/contract/trace";
import type { WorldChangeKind } from "../../../src/contract/world";
import { CLASSES, STATES } from "../../../src/world/vocab";
import { Item } from "../components/ui/item";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { recentSessionTraceRows } from "./session-trace";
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

function TraceLine({ row, latest }: { row: TraceRow; latest: boolean }) {
  const observation = row.kind === "OBSERVATION" && row.state === "done" ? row.observation : undefined;
  const subject = observation && targetLabel(observation.subject);
  const observed = observation?.state ? STATES[observation.state].label : observation && changes[observation.kind];
  const output = observed || row.output || statuses[row.state];
  return <TableRow data-trace-row={row.id} data-trace-state={row.state} aria-current={latest || undefined}>
    <td>{row.kind}</td><td>{row.name}</td><td>{subject || row.input || "—"}</td>
    <td title={statuses[row.state]}>{output}</td>
  </TableRow>;
}

export function SessionAgentTrace({ rows }: { rows: readonly TraceRow[] }) {
  const recent = recentSessionTraceRows(rows);
  const title = WORDS.manual.traceTitle;
  return <Item asChild variant="monitor" aria-label={title} className="monitor-agent-trace">
    <section>
      <h2>{title}</h2>
      <Table className="monitor-trace-table" aria-label={title}>
        <TableHeader><TableRow>{["KIND", "NAME", "INPUT", "OUTPUT"].map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
        <TableBody>{recent.length
          ? recent.map((row, index) => <TraceLine key={row.id} row={row} latest={index === recent.length - 1} />)
          : <TableRow><td colSpan={4}>{WORDS.manual.noTrace}</td></TableRow>}
        </TableBody>
      </Table>
    </section>
  </Item>;
}

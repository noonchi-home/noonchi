import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../components/ui/dialog";
import { GraphChips, TraceInputChips } from "./GraphChips";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { sessionTraceRecords, sofaViewingEvidence, type SessionTraceRow } from "./session-trace";
import { TraceObservationDetail, traceClip, traceDetail, type TraceDetail } from "./TraceObservationDetail";
import type { CancelCause } from "./user-fsm";
import { EN, traceEnglish, traceOutput, type TraceInput } from "./english";
import { traceEvent, traceName } from "./trace-names";
import { WORDS } from "./words";

const VIEWING_AREA_EMPTY = "viewing_area_empty";

function emptyViewingSelections(rows: readonly SessionTraceRow[]) {
  const done = new Map<string, SessionTraceRow>();
  const selections = new Map<string, { observation: TraceRow; device?: string }>();
  for (const row of rows) {
    if (row.state !== "done") continue;
    const cause = row.cause_id ? done.get(row.cause_id) : undefined;
    done.set(row.id, row);
    const { request_id, object_id } = row.refs;
    if (!cause || traceName(row) !== "Select" || !request_id || !object_id || cause.refs.object_id !== object_id) continue;
    const timeout = cause.fsm === "timer_end" && cause.refs.timer_activity === "watching_tv";
    const observation = timeout && cause.cause_id ? done.get(cause.cause_id) : cause;
    if (observation && traceEvent(observation) === "tv_evidence" && traceOutput(observation) === VIEWING_AREA_EMPTY &&
        observation.refs.object_id === object_id && (timeout || observation.refs.request_id === request_id)) {
      selections.set(row.id, { observation, device: timeout ? object_id : undefined });
    }
  }
  return selections;
}

function rowKey(row: SessionTraceRow) {
  return JSON.stringify([row.id, row.outputIndex ?? 0]);
}

function TraceLine({ row, latest, detail, watching, vacancy, onOpen }: {
  row: SessionTraceRow; latest: boolean; detail: TraceDetail | null; watching: boolean;
  vacancy?: { observation: TraceRow; device?: string };
  onOpen: (detail: TraceDetail, button: HTMLButtonElement) => void;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const { name, input: recordedInput, output } = traceEnglish(row);
  let args = recordedInput;
  if (vacancy && (!recordedInput || "tokens" in recordedInput)) {
    const tokens = [...(recordedInput?.tokens ?? [])];
    if (!tokens.some(token => token.value === VIEWING_AREA_EMPTY)) tokens.push({ kind: "signal", value: VIEWING_AREA_EMPTY });
    if (vacancy.device && !tokens.some(token => token.value === vacancy.device)) tokens.push({ kind: "entity", value: vacancy.device });
    args = { tokens } satisfies TraceInput;
  }
  const input = args && (watching && "parts" in args ? <GraphChips {...args.parts}>
    <Status data-trace-token="signal" data-trace-tv-watching title="TV watching observed in the same frame">tv_watching</Status>
  </GraphChips> : <TraceInputChips input={args} />);
  return <TableRow data-trace-row={row.id} data-trace-state={row.state} aria-current={latest || undefined}
    onClick={detail ? () => { if (opener.current) onOpen(detail, opener.current); } : undefined}>
    <td title={name === "Unknown" ? row.name : undefined}>{detail ? <button type="button" ref={opener} aria-haspopup="dialog"
      aria-label={`${name} · ${output} · ${detail.label}`}>{name}</button> : name}</td>
    <td title={row.input || undefined}>{input ?? "—"}</td>
    <td title={row.state}>{output}</td>
  </TableRow>;
}

const TRACE_COLUMNS = ["NAME", "INPUT", "OUTPUT"] as const;
const MAX_VISIBLE_ROWS = 8;

export function SessionAgentTrace({ rows, targets, causes, deliveries = [], userFsmRecord = false, history, archiveStartMs }: {
  rows: readonly SessionTraceRow[]; targets?: readonly (string | null | undefined)[]; causes?: readonly CancelCause[];
  deliveries?: readonly StoredNodeDelivery[]; userFsmRecord?: boolean; history?: "live" | "replay"; archiveStartMs?: number;
}) {
  const { recent: records, history: allRecords } = sessionTraceRecords(rows, targets, causes, userFsmRecord, deliveries,
    history === "replay" ? archiveStartMs ?? 0 : archiveStartMs);
  const recent = records.slice(-MAX_VISIBLE_ROWS);
  const watching = new Set(allRecords.filter(row => sofaViewingEvidence(row, deliveries)).map(row => row.id));
  const emptyViewing = emptyViewingSelections(allRecords);
  const title = WORDS.manual.traceTitle;
  const card = useRef<HTMLElement>(null);
  const historyDialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState<{ detail: TraceDetail; clip: ReturnType<typeof traceClip> } | null>(null);
  const openDetail = (detail: TraceDetail, button: HTMLButtonElement) => {
    opener.current = button;
    setSelection({ detail, clip: traceClip(detail, deliveries) });
  };
  const [size, setSize] = useState(0);
  const key = recent.map(row => `${rowKey(row)}:${row.rev}:${row.input}:${row.output}:${row.viewingObservation?.id}:${watching.has(row.id)}:${emptyViewing.get(row.id)?.observation.id}`).join("|") + "#" + size;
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
  const empty = history === "live" ? "판단·실행 기록을 기다리고 있어요."
    : history === "replay" ? "이 시점까지 기록된 판단·실행이 없어요." : EN.noTrace;
  const table = (entries: readonly SessionTraceRow[]) => <Table className="monitor-trace-table" aria-label={title} tabIndex={entries.length === 1 ? 0 : undefined}>
    <colgroup>{TRACE_COLUMNS.map(name => <col key={name} data-trace-col={name} />)}</colgroup>
    <TableHeader><TableRow>{TRACE_COLUMNS.map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
    <TableBody>{entries.length
      ? entries.map((row, index) => <TraceLine key={rowKey(row)} row={row} latest={index === entries.length - 1}
        detail={traceDetail(row, rows, emptyViewing.get(row.id)?.observation)} watching={watching.has(row.id)} vacancy={emptyViewing.get(row.id)} onOpen={openDetail} />)
      : <TableRow><td colSpan={TRACE_COLUMNS.length}>{empty}</td></TableRow>}
    </TableBody>
  </Table>;
  return <Dialog>
    <Item asChild variant="monitor" aria-label={title} className="monitor-agent-trace">
      <section ref={card} tabIndex={-1}>
        <header className="flex items-center justify-between">
          <h2>{title}</h2>
          {history && allRecords.length > shown.length && <DialogTrigger asChild><Button size="sm" variant="ghost">전체 기록</Button></DialogTrigger>}
        </header>
        {table(shown)}
      </section>
    </Item>
    {history && <DialogContent ref={historyDialog} className="monitor-trace-history sm:max-w-3xl" onEscapeKeyDown={event => {
      if (!selection) return;
      event.preventDefault();
      setSelection(null);
    }}>
      <DialogTitle>{title} 전체 기록</DialogTitle>
      {table(allRecords)}
    </DialogContent>}
    <Dialog open={!!selection} onOpenChange={open => { if (!open) setSelection(null); }}>
      {selection && <TraceObservationDetail {...selection} returnFocus={() => {
        const historyPanel = historyDialog.current;
        const fallback = historyPanel?.dataset.state === "open" ? historyPanel : card.current;
        (opener.current?.isConnected ? opener.current : fallback)?.focus();
      }} />}
    </Dialog>
  </Dialog>;
}

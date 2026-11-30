import { Bot, ChevronRight, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item, ItemTitle } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { busGroups, busMessage, recentBusActivity } from "./bus-activity";
import { MonitorMascot } from "./MonitorMascot";
import { TraceDetails } from "./TraceDetails";
import type { TraceRow } from "../../../src/contract/trace";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { WORDS } from "./words";

const W = WORDS.manual;

export function StatePair({ person, robot, onOpen }: {
  person: string | null; robot: string | null; onOpen?: (kind: "person" | "robot") => void;
}) {
  return <Item asChild variant="states" aria-label={W.statesLabel} className="grid grid-cols-2 gap-0 overflow-hidden p-0">
    <section>{(["person", "robot"] as const).map(kind => {
      const Icon = kind === "person" ? UserRound : Bot;
      const label = <span className="flex w-full items-center gap-2"><Icon size={15} aria-hidden />
        <small>{W[kind]}</small>{onOpen && <ChevronRight aria-hidden className="ml-auto" size={14} />}</span>;
      const value = <strong>{(kind === "person" ? person : robot) ?? "—"}</strong>;
      return onOpen
        ? <Button key={kind} type="button" variant="state" aria-haspopup="dialog" className="grid h-auto min-w-0 justify-stretch gap-2 whitespace-normal px-4 py-3 text-left" onClick={() => onOpen(kind)}>{label}{value}</Button>
        : <div key={kind} className="grid min-w-0 gap-2 px-4 py-3">{label}{value}</div>;
    })}</section>
  </Item>;
}

export function NodeBus({ events, verification }: { events: readonly StoredNodeDelivery[]; verification?:string }) {
  const recent = recentBusActivity(events);
  const current = recent.at(-1);
  const transitMs = current && current.received_ms - current.issued_ms;
  return <Item asChild variant="monitor" aria-label={W.bus} className="monitor-node-bus">
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h2>{W.bus}</h2>
        {transitMs !== undefined && Number.isFinite(transitMs) && transitMs >= 0 &&
          <small>{W.lastTransit} {transitMs === 0 ? W.sameStamp : (transitMs / 1000).toLocaleString("ko-KR", {maximumFractionDigits: 3}) + "초"}</small>}
      </div>
      <dl className="monitor-bus-roles">{busGroups.map((pair, row) => <div key={pair[0]}>
        <dt>{W.groups[row]}</dt>
        <dd>{pair.map(node => {
          const incoming = recent.filter(event => event.to === node);
          return <Status key={node} role="group" aria-label={node} data-bus-node={node} data-bus-recipient={node}
            size="node" variant={node === current?.from || node === current?.to ? "delivery" : "default"}>
            {incoming.length ? <ol>{incoming.map(event => <li key={event.id} data-delivery-id={event.id}
              aria-current={event === current ? "true" : undefined}>
              <span data-bus-route={event === current ? "" : undefined}>{event.from} → {node}</span>
              <span className="monitor-bus-message" data-bus-message={event === current ? "" : undefined}>{busMessage(event, events)}</span>
            </li>)}</ol> : node}
          </Status>;
        })}</dd>
      </div>)}</dl>
      {!current && <p data-bus-message>{W.noDelivery}</p>}
      {verification && <p>{verification}</p>}
    </section>
  </Item>;
}

export function SessionAgentTrace({ rows }: { rows: readonly TraceRow[] }) {
  const row = rows.at(-1);
  return <Item asChild variant="monitor" aria-label={W.traceTitle} className="monitor-agent-trace">
    <section>
      <h2>{W.traceTitle}</h2>
      <Table className="monitor-trace-table" aria-label={W.traceTitle}>
        <TableHeader><TableRow>{["KIND", "NAME", "INPUT", "OUTPUT"].map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
        <TableBody>{row ? <TableRow data-trace-row={row.id}>
          <td>{row.kind}</td><td>{row.name}</td><td>{row.input || "—"}</td><td>{row.output || "—"}</td>
        </TableRow> : <TableRow><td colSpan={4}>{W.noTrace}</td></TableRow>}</TableBody>
      </Table>
      {row && <TraceDetails row={row} cause={row.cause_id ? rows.find(item => item.id === row.cause_id) : undefined} />}
    </section>
  </Item>;
}

export function DecisionCard({ action, lines, mascot = <MonitorMascot /> }: {
  action?: string | null; lines: readonly string[]; mascot?: ReactNode;
}) {
  return <Item asChild variant="verdict" size="decision" className="monitor-thought monitor-dialogue-box">
    <section aria-label={W.decision}>
      <ItemTitle className="flex-wrap items-baseline gap-x-3">
        <h2>{W.decision}</h2>{action && <span data-decision-action>{action}</span>}
      </ItemTitle>
      <p data-dialogue aria-label={W.speaker}>{'“'+lines.join(" ")+'”'}</p>
      {mascot}
    </section>
  </Item>;
}

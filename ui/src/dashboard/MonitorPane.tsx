import { Bot, ChevronRight, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { busGroups, busMessage, recentBusActivity } from "./bus-activity";
import { MonitorMascot } from "./MonitorMascot";
import type { TraceSecond } from "./session-trace";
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

export function NodeBus({ events }: { events: readonly StoredNodeDelivery[] }) {
  const recent = recentBusActivity(events);
  const current = recent.at(-1);
  const transitMs = current && current.received_ms - current.issued_ms;
  return <Item asChild variant="monitor" aria-label={W.bus} className="monitor-node-bus">
    <section>
      <h2>{W.bus}</h2>
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h3>{W.previousDeliveries}</h3>
          {transitMs !== undefined && Number.isFinite(transitMs) && transitMs >= 0 &&
            <small>{W.lastTransit} {transitMs === 0 ? W.sameStamp : (transitMs / 1000).toLocaleString("ko-KR", {maximumFractionDigits: 3}) + "초"}</small>}
        </div>
        {current ? <ol className="grid gap-1.5">{recent.map(e => <li key={e.id} className="monitor-bus-history">
          <small data-bus-route={e === current ? "" : undefined}>{e.from} → {e.to}</small>
          <span data-bus-message={e === current ? "" : undefined}>{busMessage(e, events)}</span>
        </li>)}</ol> : <p data-bus-message>{W.noDelivery}</p>}
      </div>
      <div className="grid gap-2">
        <h3>{W.nodeRoles}</h3>
        <dl className="monitor-bus-roles">{busGroups.map((pair, row) => <div key={pair[0]}>
          <dt><small>{W.groups[row]}</small></dt>
          <dd className="grid grid-cols-2 gap-1">{pair.map(node => <Status key={node} data-bus-node={node}
            size="node" variant={node === current?.from || node === current?.to ? "delivery" : "default"}>{node}</Status>)}</dd>
        </div>)}</dl>
      </div>
    </section>
  </Item>;
}

export function SessionAgentTrace({ groups }: { groups: readonly TraceSecond[] }) {
  return <Item asChild variant="monitor" aria-label={W.traceTitle} className="monitor-agent-trace">
    <section>
      <h2>{W.traceTitle}</h2>
      {groups.length ? <ol className="monitor-trace-seconds">{groups.map(({second, lines}) =>
        <li key={second} className="monitor-trace-second">
          <strong>{second}초</strong>
          <div className="grid min-w-0 gap-1">{lines.map(line => <div className="monitor-trace-line" key={line.label + line.text}>
            <small>{line.label}</small><span>{line.text}</span>
          </div>)}</div>
        </li>)}</ol> : <p>{W.traceEmpty}</p>}
    </section>
  </Item>;
}

export function DecisionCard({ lines, mascot = <MonitorMascot /> }: {
  lines: readonly string[]; mascot?: ReactNode;
}) {
  return <section aria-label={W.decision} className="monitor-thought">
    <Item variant="verdict" size="talk" className="monitor-dialogue-box">
      <h2 data-speaker>{W.speaker}</h2>
      <p data-dialogue>{lines.join(" ")}</p>
    </Item>
    {mascot}
  </section>;
}

import { Bot, ChevronRight, UserRound } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item, ItemContent, ItemTitle } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { busGroups, busMessage, recentBusActivity } from "./bus-activity";
import { MonitorMascot } from "./MonitorMascot";
import { WORDS } from "./words";

const W = WORDS.manual;

export function StatePair({ person, robot, onOpen }: {
  person: string; robot: string; onOpen?: (kind: "person" | "robot") => void;
}) {
  return <Item asChild variant="states" aria-label={W.statesLabel} className="grid grid-cols-2 gap-0 overflow-hidden p-0">
    <section>{(["person", "robot"] as const).map(kind => {
      const Icon = kind === "person" ? UserRound : Bot;
      const label = <span className="flex w-full items-center gap-2"><Icon size={15} aria-hidden />
        <small>{W[kind]}</small>{onOpen && <ChevronRight aria-hidden className="ml-auto" size={14} />}</span>;
      const value = <strong>{kind === "person" ? person : robot}</strong>;
      return onOpen
        ? <Button key={kind} type="button" variant="state" aria-haspopup="dialog" className="grid h-auto min-w-0 justify-stretch gap-2 whitespace-normal px-4 py-3 text-left" onClick={() => onOpen(kind)}>{label}{value}</Button>
        : <div key={kind} className="grid min-w-0 gap-2 px-4 py-3">{label}{value}</div>;
    })}</section>
  </Item>;
}

export function NodeBus({ events }: { events: readonly StoredNodeDelivery[] }) {
  const recent = recentBusActivity(events);
  const current = recent.at(-1);
  const earlier = recent.slice(0, -1);
  return <Item asChild variant="monitor" aria-label={W.bus} className="monitor-node-bus">
    <section>
      <h2>{W.bus}</h2>
      <Item asChild variant="signal" size="sm" className="grid gap-1">
        <div><small>{W.currentDelivery}</small>
          <strong data-bus-message>{current ? busMessage(current, events) : W.noDelivery}</strong>
          {current && <span data-bus-route>{current.from} → {current.to}</span>}
        </div>
      </Item>
      {earlier.length > 0 && <div className="grid gap-1.5">
        <h3>{W.previousDeliveries}</h3>
        <ol className="grid gap-1.5">{earlier.map(e => <li key={e.id} className="monitor-bus-history">
          <small>{e.from} → {e.to}</small><span>{busMessage(e, events)}</span>
        </li>)}</ol>
      </div>}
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

export function DecisionCard({ action, facts, mascot = <MonitorMascot /> }: {
  action: string; facts: ReadonlyArray<readonly [string, ReactNode]>; mascot?: ReactNode;
}) {
  return <Item asChild variant="verdict" size="decision" aria-label={W.decision} className="monitor-thought">
    <section>
      <ItemContent className="grid min-w-0 gap-2">
        <h2>{W.decision}</h2><ItemTitle>{action}</ItemTitle>
        {facts.length > 0 && <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
          {facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}
        </dl>}
      </ItemContent>
      {mascot}
    </section>
  </Item>;
}

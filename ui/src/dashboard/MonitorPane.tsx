import { Bot, ChevronRight, UserRound } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item, ItemContent, ItemTitle } from "../components/ui/item";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { Status, StatusIndicator } from "../components/ui/status";
import { lastWhere } from "./manual-timeline";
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

const groups = [["phone", "devices"], ["perception", "world"], ["brain", "goal"], ["manager", "act"]];
const positions = new Map(groups.flatMap((pair, row) => pair.map((node, col) =>
  [node, { col, y: 12.5 + row * 25 }] as const)));
const busLines = "M27 12.5V87.5 " + groups.map((_, row) => `M27 ${12.5 + row * 25}H83`).join(" ");

function deliveryPath(event: StoredNodeDelivery) {
  const from = positions.get(event.from);
  const to = positions.get(event.to);
  if (!from || !to || from === to) return "";
  const fromEdge = from.col ? 66 : 60;
  const toEdge = to.col ? 66 : 60;
  const arrowBase = toEdge + (to.col ? -1.5 : 1.5);
  return `M${fromEdge} ${from.y} H63 V${to.y} H${toEdge} M${arrowBase} ${to.y - 1.2} L${toEdge} ${to.y} L${arrowBase} ${to.y + 1.2}`;
}

export function NodeBus({ events }: { events: readonly StoredNodeDelivery[] }) {
  const event = lastWhere(events, e => positions.has(e.from) && positions.has(e.to));
  return <Item asChild variant="monitor" aria-label={W.bus} className="monitor-node-bus">
    <section>
      <header className="flex items-center justify-between gap-2"><h2>{W.bus}</h2>
        <Status variant="brand" size="legend"><StatusIndicator />{W.activeNodes}</Status></header>
      <div className="relative my-2 grid flex-1">
        <LineDrawSvg path={busLines} tone="bus" stretch width={100} height={100} strokeWidth={1} className="pointer-events-none absolute inset-0 h-full w-full" />
        {event && <LineDrawSvg path={deliveryPath(event)} tone="delivery" stretch width={100} height={100} strokeWidth={1.75} className="pointer-events-none absolute inset-0 h-full w-full" />}
        {groups.map((pair, row) => <div key={pair[0]} className="relative grid min-h-[clamp(2.65rem,6vh,4rem)] grid-cols-[26%_4%_30%_6%_32%] items-center">
          <small>{W.groups[row]}</small>{pair.map((node, col) => <Status key={node} data-bus-node={node}
            className={col ? "col-start-5" : "col-start-3"} size="node"
            variant={node === event?.from || node === event?.to ? "delivery" : "default"}>{node}</Status>)}</div>)}
      </div>
      <Item variant="signal" size="sm" className="block">
        {event && <small data-bus-route>{event.from} → {event.to}</small>}
        <p data-bus-message>{event?.message ?? W.noDelivery}</p>
      </Item>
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

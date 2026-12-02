import { Bot, ChevronRight, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { Button } from "../components/ui/button";
import { Item, ItemTitle } from "../components/ui/item";
import { busMessage, recentBusActivity } from "./bus-activity";
import { MonitorMascot } from "./MonitorMascot";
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

/** Node Bus: 지금까지 받은 가장 최근 전달 한 줄(「보낸 노드 → 받은 노드 · 메시지 · 걸린 시간」). 카드 크기는 고정이다(2026-12-01 사용자 결정). */
export function NodeBus({ events, verification }: { events: readonly StoredNodeDelivery[]; verification?:string }) {
  const current = recentBusActivity(events).at(-1);
  const transitMs = current && current.received_ms - current.issued_ms;
  const transit = transitMs !== undefined && Number.isFinite(transitMs) && transitMs >= 0 &&
    (transitMs === 0 ? W.sameStamp : (transitMs / 1000).toLocaleString("ko-KR", {maximumFractionDigits: 3}) + "초");
  return <Item asChild variant="monitor" aria-label={W.bus} className="monitor-node-bus">
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h2>{W.bus}</h2>
        {verification && <small data-bus-footer>{verification}</small>}
      </div>
      <p data-bus-line>{current ? <>
        <span data-bus-route>{current.from} → {current.to}</span> · <span data-bus-message>{busMessage(current, events)}</span>
        {transit && <> · <span data-bus-transit>{transit}</span></>}
      </> : W.noDelivery}</p>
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

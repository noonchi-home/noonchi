import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Item, ItemTitle } from "../components/ui/item";
import { MonitorMascot } from "./MonitorMascot";
import { EN } from "./english";
import { WORDS } from "./words";

const W = WORDS.manual;

export function StatePair({ person, robot, onOpen }: {
  person: string | null; robot: string | null; onOpen?: (kind: "person" | "robot") => void;
}) {
  // 시안: 두 칸(panel 바탕) 사이 간격, 칸마다 작은 이름 줄과 큰 값. 사용자 상태 값만 brand 글
  return <Item asChild variant="states" aria-label={W.statesLabel} className="monitor-states grid grid-cols-2 gap-4 p-0">
    <section>{(["person", "robot"] as const).map(kind => {
      const label = <small>{EN[kind]}</small>;
      const state = kind === "person" ? person : robot;
      const value = <strong data-state-value={kind} title={state ?? undefined}>{state ?? "—"}</strong>;
      return onOpen
        ? <Button key={kind} type="button" variant="state" aria-haspopup="dialog" className="grid min-w-0 justify-stretch gap-1 px-4 py-3.5 text-left" onClick={() => onOpen(kind)}>{label} {value}</Button>
        : <div key={kind} className="grid min-w-0 gap-1 px-4 py-3.5">{label} {value}</div>;
    })}</section>
  </Item>;
}

export function DecisionCard({ action, lines, timerSeconds = null, mascot = <MonitorMascot /> }: {
  action?: string | null; lines: readonly string[]; timerSeconds?: number | null; mascot?: ReactNode;
}) {
  return <Item asChild variant="verdict" size="decision" className="monitor-thought monitor-dialogue-box">
    <section aria-label={W.decision}>
      <div className="monitor-decision-copy">
        <ItemTitle className="flex-wrap items-baseline gap-x-3">
          <h2>{W.decision}</h2>{action && <span data-decision-action>{action}</span>}
        </ItemTitle>
        <p data-dialogue aria-label={W.speaker}>{'“'+lines.join(" ")+'”'}</p>
      </div>
      <div className="monitor-timer" role="timer" aria-hidden={timerSeconds === null}>
        {timerSeconds !== null && <><small>{EN.timerTrigger}</small><strong>{EN.seconds(timerSeconds)}</strong></>}
      </div>
      {mascot}
    </section>
  </Item>;
}

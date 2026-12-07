import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Item, ItemTitle } from "../components/ui/item";
import { MonitorMascot } from "./MonitorMascot";
import { EN } from "./english";
import { WORDS } from "./words";
import type { RobotStep } from "../../../src/contract/machines";
import type { TraceRow } from "../../../src/contract/trace";
import { cupStepKey, STEP_LABEL } from "../../../src/act/labels";
import { lastWhere } from "./manual-timeline";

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

const speech = (text: string) => text.trim()
  .replace(/^(?:"([^"]*)"|“([^“”]*)”)[.。]?$/, "$1$2").trim()
  .replace(/(?<![.。])[.。]$/, "");

export function DecisionCard({ action, lines, step, command, confirmation, trace = [], timerSeconds = null, mascot = <MonitorMascot /> }: {
  action?: string | null; lines: readonly string[]; step?: RobotStep | null; command?: string | null;
  confirmation?: string; trace?: readonly TraceRow[]; timerSeconds?: number | null; mascot?: ReactNode;
}) {
  const operation = lastWhere(trace, row => row.state === "pending" &&
    (row.kind === "TOOL" || (row.kind === "EXECUTION" && !!row.refs.step_id)));
  const commandKey = command && cupStepKey(undefined, command);
  const execution = step?.label || (commandKey && STEP_LABEL[commandKey]) ||
    (!command && operation && [operation.input, operation.name].filter(Boolean).join(" · "));
  const active = !!(execution || command);
  const judgment = active ? execution : action;
  const dialogue = speech(confirmation || command || (active ? "" : lines.join(" ")));
  const instruction = confirmation && command ? speech(command) : undefined;
  return <Item asChild variant="verdict" size="decision" className="monitor-dialogue-box">
    <section aria-label={W.decision} data-executing={active || undefined}>
      {mascot}
      <div className="monitor-decision-copy">
        <ItemTitle className="flex-wrap items-baseline gap-x-2 gap-y-0">
          <h2>{W.decision}</h2>{judgment && judgment !== dialogue && <span data-decision-action>{judgment}</span>}
        </ItemTitle>
        {dialogue && <p data-dialogue data-confirmation={confirmation ? true : undefined} aria-label={W.speaker}>{dialogue}</p>}
        {instruction && instruction !== dialogue && <p data-phone-instruction>{instruction}</p>}
      </div>
      <div className="monitor-timer" role="timer" aria-hidden={timerSeconds === null}>
        {timerSeconds !== null && <><small>{EN.timerTrigger}</small><strong>{EN.seconds(timerSeconds)}</strong></>}
      </div>
    </section>
  </Item>;
}

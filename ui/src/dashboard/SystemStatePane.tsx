import { useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { DecisionCard, StatePair } from "./MonitorPane";
import { MonitorLayout } from "./MonitorLayout";
import type { SystemStateView } from "./system-state";
import { WORDS } from "./words";
import { useCountdown } from "./use-countdown";
import { SceneGraphCard } from "./SceneGraphCard";
import type { SceneRow } from "./scene-graph";
import type { TraceRow } from "../../../src/contract/trace";
import { traceOutput } from "./english";
import { traceEvent, traceName } from "./trace-names";
import { lastWhere } from "./manual-timeline";
import { tvVacancyWait } from "./user-fsm";

const W = WORDS.manual;

export function SystemStatePane({ state, liveStep, command, sceneRows = null, trace, stage, tracePanel }: {
  state: SystemStateView;
  liveStep?: SystemStateView["activeStep"];
  command?: string | null;
  sceneRows?: readonly SceneRow[] | null;
  trace?: readonly TraceRow[];
  stage?: ReactNode;
  tracePanel?: ReactNode;
}) {
  const [details, setDetails] = useState<"person" | "robot" | null>(null);
  const { person, agent, robot } = state;
  const timer = useCountdown(state.timerEndMs ?? null);
  const latestTrigger = trace && lastWhere(trace, row =>
    traceEvent(row) === "trigger" && traceName(row) === "Trigger" && row.state === "done" && !!row.output);
  const lines = agent.action ? [`지금 살피는 일은 ‘${agent.action}’예요. 현재 상태는 ‘${agent.state}’예요.`] :
    [agent.state === WORDS.learning ? "평소에 어떻게 지내시는지 배우고 있어요." : "지금은 어떤 활동을 하시는지 지켜보고 있어요."];
  if (agent.next.length) lines.push(`다음에는 ${agent.next.map(value => "‘" + value + "’").join(", ")} 중 어느 쪽인지 살펴볼게요.`);
  const vacancy = state.tvVacancyTimer && timer !== null ? tvVacancyWait(timer) : null;
  const waiting = vacancy?.lines ?? (timer === null ? lines : [W.userFsm.waitTimer(timer)]);
  return <>
    <MonitorLayout stage={stage} summary={<>
      <DecisionCard action={vacancy?.action ?? agent.action} lines={waiting}
        step={liveStep === undefined ? state.activeStep : liveStep} command={command} trace={trace} timerSeconds={timer} />
      <StatePair person={person.now} robot={robot.state} onOpen={setDetails} />
    </>} evidence={<>
      <SceneGraphCard rows={sceneRows} trigger={latestTrigger ? {trigger:traceOutput(latestTrigger),evidence:null} : null} />
      {tracePanel}
    </>} />
    <Dialog open={details !== null} onOpenChange={open => { if (!open) setDetails(null); }}>
      <DialogContent><DialogTitle>{details && W[details]}</DialogTitle>
        {details === "person" ? <>
          <p>{[person.prev, person.now].filter(Boolean).join(" → ") || W.waitingPerson}</p>
          {person.edge && <p>{person.edge}</p>}
        </> : <>
          <p>{robot.state ?? W.noStates}</p>{robot.step && <p>{robot.step}</p>}{robot.device && <p>{robot.device}</p>}
        </>}
      </DialogContent>
    </Dialog>
  </>;
}

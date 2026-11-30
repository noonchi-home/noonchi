import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { DecisionCard, StatePair } from "./MonitorPane";
import type { SystemStateView } from "./system-state";
import { WORDS } from "./words";

const W = WORDS.manual;

export function SystemStatePane({ state }: { state: SystemStateView }) {
  const [details, setDetails] = useState<"person" | "robot" | null>(null);
  const { person, agent, robot } = state;
  const lines = agent.action ? [`지금 살피는 일은 ‘${agent.action}’예요. 현재 상태는 ‘${agent.state}’예요.`] :
    [agent.state === WORDS.learning ? "평소에 어떻게 지내시는지 배우고 있어요." : "지금은 어떤 활동을 하시는지 지켜보고 있어요."];
  if (agent.next.length) lines.push(`다음에는 ${agent.next.map(value => "‘" + value + "’").join(", ")} 중 어느 쪽인지 살펴볼게요.`);
  return <div data-system-state className="flex h-full flex-col gap-3 overflow-y-auto pt-5 [&>section]:shrink-0">
    <StatePair person={person.now} robot={robot.state} onOpen={setDetails} />
    <DecisionCard action={agent.action} lines={lines} />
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
  </div>;
}

import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { DecisionCard, StatePair } from "./MonitorPane";
import type { SystemStateView } from "./system-state";
import { WORDS } from "./words";

const W = WORDS.manual;

export function SystemStatePane({ state }: { state: SystemStateView }) {
  const [details, setDetails] = useState<"person" | "robot" | null>(null);
  const { person, agent, robot } = state;
  const facts: [string, string][] = [];
  if (agent.action) facts.push([W.decisionBasis, agent.state]);
  if (agent.next.length) facts.push([W.checkNext, agent.next.join(" · ")]);
  return <div data-system-state className="grid h-full content-start gap-3 overflow-y-auto px-[clamp(12px,3%,24px)] pt-14 pb-4">
    <StatePair person={person.now ?? W.waitingPerson} robot={robot.state} onOpen={setDetails} />
    <DecisionCard action={agent.action ?? agent.state} facts={facts} />
    <Dialog open={details !== null} onOpenChange={open => { if (!open) setDetails(null); }}>
      <DialogContent><DialogTitle>{details && W[details]}</DialogTitle>
        {details === "person" ? <>
          <p>{[person.prev, person.now].filter(Boolean).join(" → ") || W.waitingPerson}</p>
          {person.edge && <p>{person.edge}</p>}
        </> : <>
          <p>{robot.state}</p>{robot.step && <p>{robot.step}</p>}{robot.device && <p>{robot.device}</p>}
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}

import { Outbox, type Body, type BusNode, type Clock } from "../bus/index.js";
import type { DecisionRecord } from "../contract/events.js";
import { saidIn } from "../world/labels.js";
import { TaskManager } from "./manager.js";

type Input = Body<"/brain/decision">;
type Job = DecisionRecord & { input: Input };

export function managerRoutes(node: BusNode, clock: Clock) {
  const manager = new TaskManager<Job>();
  const out = new Outbox(node, { clock, log: (s) => console.warn(s) });
  let work: Body<"/act/work"> | null = null;
  const send = (items:Body<"/manager/directive">[]) => { for (const item of items) out.push("/manager/directive",item); };
  const dispatch = () => { if (work) send(manager.directives(work,clock.now())); };
  node.on("/goal/intent", i=>{send(manager.intent(i));dispatch();});
  node.on("/brain/tv_intent", i=>{
    if (i.op === "offer" && (i.kind !== "tv_off" || i.source !== "manual_fsm")) return;
    send(manager.intent(i));dispatch();
  });
  node.on("/act/directive_result", r=>{manager.finishDirective(r.id);dispatch();});
  node.every(250,dispatch);
  const sample = (at: number) => {
    if (!work) return;
    const changed = manager.transition({ ...work, goal: work.active || !!work.goal && !["used", "dropped"].includes(work.goal.status) }, at);
    if (changed) {
      out.push("/manager/state", changed);
      out.push("/manager/changes", changed);
    }
  };
  const offer = (input: Input) => {
    const d = input.decision;
    if (d.source==="speech" || (d.action && !d.late && d.status==="valid" && saidIn(d.textSent).length)) send(manager.interruptDirectives());
    const gate = work && d.action && d.status === "valid" && !d.late
      ? manager.offer({ ...d, input }, d.source === "speech" || saidIn(d.textSent).length > 0, work) : "take";
    out.push("/manager/order", { input, gate, resumed: false });
    sample(clock.now());
  };
  node.on("/act/work", (w) => {
    work = w;
    const waiting = manager.take(w);
    if (waiting) out.push("/manager/order", { input: waiting.input, gate: "take", resumed: true });
    dispatch();
    sample(w.at_ms);
  });
  node.on("/brain/decision", offer);
  node.on("/manager/request", (r) => {
    if (r.kind === "speech") offer(r.input);
    else { manager.cancel(); send(manager.interruptDirectives()); sample(clock.now()); }
  });
  return out;
}

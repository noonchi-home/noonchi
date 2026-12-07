import type { BusNode, Outbox } from "../../bus/index.js";
import type { PlannedCommand, PlannedCommandMessage } from "../../contract/phone.js";
import type { AgentStepKind } from "../../contract/plan-work.js";

/** 하나뿐인 명령 줄. 전송 중 들어온 명령도 먼저 받은 명령 뒤에 보낸다. */
export class RobotPhone {
  private current: string | null = null;
  private sending = false;
  private closed = false;
  private readonly intents: { message: PlannedCommandMessage; step?: AgentStepKind }[] = [];

  constructor(private readonly toPhone: (msg: PlannedCommandMessage, step?: AgentStepKind) => void) {}

  show(command: PlannedCommand, step?: AgentStepKind): void { this.accept(command, step); }
  clear(id: string): void { this.accept({ type: "command_clear", id }); }

  private accept(message: PlannedCommandMessage, step?: AgentStepKind): void {
    if (this.closed) return;
    this.intents.push({ message, step });
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.intents.length) {
        const { message: next, step } = this.intents.shift()!;
        if (next.type === "command_clear") {
          if (next.id && next.id !== this.current) continue;
          this.current = null;
          this.toPhone(next);
        } else {
          this.current = next.id;
          // 소리 등급(src/contract/phone.ts TalkGrade): 답 단추가 「완료」 말고 있는 명령(시간 초과·남은 음료·물어보기)은 question
          this.toPhone(next.choices.some((x) => x.id !== "done") ? { ...next, grade: "question" } : next, step);
        }
      }
    } finally {
      this.sending = false;
    }
  }

  shows(id:string):boolean { return this.current===id; }

  close(): void {
    this.closed = true;
    this.intents.length = 0;
    this.current = null;
  }
}

const revisions = new WeakMap<object, number>();

/** 실제 폰이 받은 차례를 지키고, 늦게 붙는 폰에는 마지막 명령만 되살린다. */
export function emitRobotCommand(out: Pick<Outbox, "push"> | Pick<BusNode, "publish">, cmd: PlannedCommandMessage) {
  const revision = (revisions.get(out) ?? 0) + 1;
  revisions.set(out, revision);
  const body = { cmd, revision };
  if ("push" in out) {
    out.push("/act/phone_changes", body);
    return out.push("/act/phone_command", body);
  }
  return out.publish("/act/phone_changes", body).then(() => out.publish("/act/phone_command", body));
}

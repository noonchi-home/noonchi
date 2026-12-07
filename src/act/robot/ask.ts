// 실행 추적의 실제 폰 질문: 시간 초과로 다시 묻기(계속·그만), 컵 안 보기 뒤 남은 음료를 버려도 될지(leftover).
// 물을 폰(판본이 맞는 폰)이 없으면 기다리지 않고 실패로 닫는다.
import { EXEC_TEXT } from "../labels.js";
import { Part, choicesOf, type Run } from "../track/core.js";

/** 실제 폰에 띄운 질문: 시간 초과로 다시 묻기, 컵 안 보기 뒤 남은 음료를 버려도 될지(leftover). */
export type Asking = { why: "again" } | { why: "leftover" };

/** 실제 폰 질문 띄우기. */
export class Questions extends Part {
  /** 실제 폰에 질문: 위에 질문, 아래 답 단추. 물을 폰(판본이 맞는 폰)이 없으면 기다리지 않고 실패로 닫는다. */
  ask(r: Run, asking: Asking, text: string, stepId: string): void {
    if (!this.core.start.phoneOk()) return this.core.steps.finish(r, "failed", EXEC_TEXT.phoneGone);
    const now = this.clock.now();
    Object.assign(r, { asking, askAt: now, spokeAt: now });
    r.sent = {
      type: "command", id: r.plan.view.id, step: stepId, text, vision: null,
      choices: choicesOf(r, this.core.stepOf(r)).map(({ id, label }) => ({ id, label })), target: null, speak: true,
    };
    this.core.robot.commands.show(r.sent, "ask");
  }
}

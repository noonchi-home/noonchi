// 가전 명령 정책: 말로 시킨 명령·계획의 기기 단계·외부 API 모두 이 길로 실행한다. 묻지 않고 바로 실행한다.
// 명령은 그 기기 사양으로 정규화하고, 사양·상태로 할 수 없는 명령만 오류로 돌려준다. 집을 닫는 중이면 실행하지 않는다.

import { isUnknown } from "../devices/index.js";
import type { Command, CommandResult, DeviceHub } from "../contract/devices.js";
import { checkCommand, normalizeCommand } from "../devices/index.js";
import { DEVICE_VERB, STEP_LABEL } from "../act/labels.js";
import { toolForCommand } from "./phrases.js";

/** 명령 이름: 「거실 천장등 켜기」. */
export function commandName(label: string, cmd: Command): string {
  return STEP_LABEL.device(label, DEVICE_VERB[toolForCommand(cmd)] ?? "");
}

/** 정책을 닫은 뒤(집을 닫는 중) 가전 명령의 답. */
export const POLICY_CLOSED = "집을 닫는 중이라 실행하지 않았어요.";

export class Policy {
  /** 닫혔다(집을 닫는 중): 가전 명령을 하지 않는다. */
  private closed = false;

  /** 닫는다(집을 닫기 시작함): 그 뒤 가전 명령(guard)은 하지 않는다(말·API·실행 추적 모두 이 길이다). */
  close(): void {
    this.closed = true;
  }

  /** 정책을 거쳐 명령한다. 사양·상태로 할 수 없는 명령이면 오류, 그 밖에는 바로 실행한다. 닫혔으면 하지 않는다. */
  async guard(hub: DeviceHub, id: string, cmd: Command, commandId?: string): Promise<CommandResult> {
    if (this.closed) return { ok: false, error: POLICY_CLOSED };
    const spec = hub.list().find((d) => d.id === id);
    if (!spec) return { ok: false, error: `기기를 찾을 수 없습니다: ${id}` };
    const c = normalizeCommand(spec, cmd);
    const state = hub.get(id);
    // 상태를 모르면 상태에 기대는 사전 검사는 건너뛴다. 실행할 수 있는지는 안쪽 허브가 실제 상태로 다시 본다
    const invalid = checkCommand(spec, c, isUnknown(state) ? undefined : state);
    if (invalid) return { ok: false, error: invalid, state };
    return hub.command(id, c, commandId);
  }
}

// 가전 도구 실행을 Agent Trace 줄로 감싼다(결과는 그대로): 서버(src/server/home/act.ts)와 시험 재생(tests/helpers/scenario1-replay.ts)이 같이 쓴다.
// TV 규칙 끄기(why "tv_rule")는 열린 계획과 상관없이 그 요청 id로 묶은 「끄기 실행」이다(TV 규칙 줄과 한 활동). 그 밖은 열린 계획 단계에, 열린 계획이 없으면 요청 id에 묶는다.
import type { DeviceRunner } from "../../act/index.js";
import { AGENT_TOOLS, PRESS_REMOTE, toolCommand } from "../../agent/index.js";
import type { PlanView } from "../../contract/plan.js";
import type { TracePort } from "../../contract/trace.js";
import { measuredTrace } from "../../shared/trace.js";

export function traceDeviceCommand(tool: string, deviceId: string, args: Record<string, unknown>) {
  const schema = AGENT_TOOLS.find(candidate => candidate.name === tool)?.schema;
  const parsed = schema?.safeParse({ ...args, device_id: deviceId });
  return parsed?.success ? toolCommand(tool, parsed.data) ?? undefined : undefined;
}

export function tracedRun(o: { trace: () => TracePort | undefined; plans: { current(): PlanView | null }; kindOf: (id: string) => string | undefined }, devices: DeviceRunner): DeviceRunner {
  return {
    ...devices,
    run: (tool, deviceId, args, live, commandId, why) => {
      const plan = o.plans.current();
      const open = plan && (plan.status === "planned" || plan.status === "running") ? plan : null;
      const step = open?.steps.find(candidate => candidate.status === "active");
      const byRequest = { ...(commandId ? { request_id: commandId } : {}), object_id: deviceId };
      const refs = why === "tv_rule" ? byRequest : open ? { plan_id: open.id, step_id: step?.id, object_id: deviceId } : byRequest;
      // 시험 모드 리모컨 단추(sent 없음)는 신호를 보내지 않았으니 확인 못 함으로 닫는다. 계획 단계는 결과(ok) 그대로 끝난다
      return measuredTrace(o.trace(), why === "tv_rule" ? "tv_off_run" : "device_tool", refs, undefined, () => devices.run(tool, deviceId, args, live, commandId, why),
        result => result.data === "recording_received" ? "command_received"
          : result.unverified ? "unconfirmed" : !result.ok ? null
          : tool === PRESS_REMOTE && result.sent !== true ? "unconfirmed" : "device_ack",
        { device: o.kindOf(deviceId), deviceCommand: traceDeviceCommand(tool, deviceId, args) });
    },
  };
}

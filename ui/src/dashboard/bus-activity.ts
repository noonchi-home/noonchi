import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { lastWhere } from "./manual-timeline";

export const busGroups = [
  { name: "agent", nodes: ["brain", "goal", "manager", "act"] },
  { name: "environment", nodes: ["phone", "perception", "world", "devices"] },
] as const;
const nodes = new Set<string>(busGroups.flatMap(group => [...group.nodes]));

export function busMessage(event: StoredNodeDelivery, events: readonly StoredNodeDelivery[]) {
  if (event.topic === "/device/result" && event.disposition === "recording_received") {
    const command = event.command_id && lastWhere(events, e => e.session === event.session && e.id < event.id &&
      e.topic === "/device/command" && e.command_id === event.command_id && e.from === event.to && e.to === event.from);
    return command ? command.message + " 수신" : "기기 어댑터에서 명령 수신";
  }
  if (event.topic === "/act/directive_result" && event.status === "unknown") {
    const directive = event.task_id && lastWhere(events, e => e.session === event.session && e.id < event.id &&
      e.topic === "/manager/directive" && e.task_id === event.task_id && e.from === event.to && e.to === event.from);
    return directive ? directive.message + " · 실행 결과 미확인" : "실행 결과 미확인";
  }
  if (event.topic === "/device/changes" && event.power && event.device_id?.startsWith("tv_")) {
    const power = event.power === "off" ? "TV 꺼짐" : "TV 켜짐";
    if (event.status === "observed") return power + " 관찰";
    if (event.status === "simulated") return power + " · 트윈 상태";
  }
  return event.message;
}

/** The controller supplies only deliveries up to the visible instant in this take. */
export function recentBusActivity(events: readonly StoredNodeDelivery[]) {
  const recent: StoredNodeDelivery[] = [];
  for (let i = events.length - 1; i >= 0 && recent.length < 3; i--) {
    const e = events[i]!;
    if (!nodes.has(e.from) || !nodes.has(e.to) || e.from === e.to) continue;
    const newer = recent.at(-1);
    if (newer && newer.session !== e.session) break;
    if (newer && newer.from === e.from && newer.to === e.to && newer.topic === e.topic &&
      newer.task_id === e.task_id && newer.step_id === e.step_id && newer.command_id === e.command_id &&
      newer.status === e.status && newer.disposition === e.disposition && newer.message === e.message) continue;
    recent.push(e);
  }
  return recent.reverse();
}

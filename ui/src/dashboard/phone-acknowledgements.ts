import type { SessionPoint } from "./manual-timeline";

export const NOD_MS = 400;
interface PhoneAcknowledgement { id: number; playbackMs?: number }

export function phoneAcknowledgements(points: readonly SessionPoint[]) {
  const sent = new Map<string, number>();
  const acknowledged = new Set<string>();
  let segment: string | undefined;
  let previous: PhoneAcknowledgement | undefined;
  return points.map(point => {
    if (point.segment !== segment) {
      sent.clear();
      acknowledged.clear();
      previous = undefined;
      segment = point.segment;
    }
    const event = point.delivery;
    if (event?.from !== "phone" || !event.task_id || !event.step_id) return previous;
    const step = JSON.stringify([event.session, event.task_id, event.step_id]);
    if (event.topic === "/phone/command_sent" && event.status === "sent" && !sent.has(step))
      sent.set(step, event.received_ms);
    const sentAt = sent.get(step);
    if (event.topic === "/phone/progress" && event.to === "act" && event.status === "received" &&
        event.command_id && sentAt !== undefined && event.received_ms >= sentAt && !acknowledged.has(step)) {
      acknowledged.add(step);
      previous = { id: event.id, playbackMs: point.playback && point.playback.seconds * 1000 };
    }
    return previous;
  });
}

export function archivedNodAge(receipt: PhoneAcknowledgement | undefined, timeMs: number) {
  if (receipt?.playbackMs === undefined) return undefined;
  const age = timeMs - receipt.playbackMs;
  return age >= 0 && age < NOD_MS ? age : undefined;
}

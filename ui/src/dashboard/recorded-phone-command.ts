import type { SessionPoint } from "./manual-timeline";

/** Before captions were recorded, regular numbered plan steps used the public instruction.
 * Approval and timeout questions used separate step IDs. A socket receipt is still required. */
function numberedStep(plan: string, step: string) {
  return step.startsWith(plan + ":") && /^[1-9]\d*$/.test(step.slice(plan.length + 1));
}

export function recordedPhoneCommand(points: readonly SessionPoint[], index: number, exact: boolean, cursor = points[index]): string | null {
  if (index < 0 || !cursor?.segment || !cursor.playback) return null;
  const exactFrame = exact && !cursor.trace;
  if (exactFrame && cursor.recording?.url !== cursor.playback.url) return null;
  const capture = exactFrame ? cursor.delivery?.observed_ms ?? cursor.atMs : cursor.playbackCaptureMs ?? cursor.atMs;
  let start = index;
  while (start > 0 && points[start - 1]?.segment === cursor.segment) start--;
  let published: { plan: string; step: string; text: string } | undefined;
  let visible: { plan: string; step: string; text: string } | null = null;
  for (let i = start; i <= index; i++) {
    const point = points[i]!;
    const event = point.delivery;
    if ((event?.observed_ms ?? point.atMs) > capture) continue;
    const receipt = point.receipt;
    if (receipt?.kind === "phone_command")
      published = {plan:receipt.planId, step:receipt.step, text:receipt.text};
    if (receipt?.kind === "execution" && receipt.planId === visible?.plan &&
        (receipt.state === "done" || receipt.state === "failed")) visible = null;
    if (!event) continue;
    if (event.step && visible && numberedStep(visible.plan, visible.step) &&
        visible.step !== event.step.plan_id + ":" + event.step.number) visible = null;
    if (event.topic === "/act/phone_changes" && event.to === "phone") {
      if (event.status === "received" && event.task_id && event.step_id)
        published = {plan:event.task_id, step:event.step_id, text:event.message};
      const clears = event.status === "cleared" || event.status === "done" || event.status === "failed" || event.status === "cancelled";
      if (clears && (!event.task_id || event.task_id === visible?.plan)) visible = null;
    }
    if (event.topic === "/phone/command_sent" && event.from === "phone" && event.status === "sent" && event.task_id && event.step_id) {
      const legacy = published?.plan === event.task_id && published.step === event.step_id && numberedStep(event.task_id, event.step_id);
      const text = event.caption === undefined ? (legacy ? published!.text : null) : event.caption;
      visible = text ? {plan:event.task_id, step:event.step_id, text} : null;
    }
  }
  return visible?.text ?? null;
}

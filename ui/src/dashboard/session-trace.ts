import type { ManualEntry } from "../../../src/contract/manual-learning";
import { busMessage } from "./bus-activity";
import type { SessionPoint } from "./manual-timeline";
import { observedTvResults } from "./observed-tv-result";
import { WORDS } from "./words";

const W = WORDS.manual;
export interface TraceLine { label: string; text: string }
export interface TraceSecond { second: number; lines: TraceLine[] }

export function sessionTrace(points: readonly SessionPoint[], entries: readonly ManualEntry[], index: number, visibleSeq: number, live: boolean) {
  const tip = points[index];
  if (!tip) return [];
  const visible = points.slice(0, index + 1).filter(p =>
    p.segment === tip.segment && (tip.archiveStartSeq === undefined || p.seq >= tip.archiveStartSeq));
  const deliveries = visible.flatMap(p => p.delivery ? [p.delivery] : []);
  const tv = observedTvResults(deliveries);
  const journal = new Map(entries.map(e => [e.seq, e]));
  const manualPower = new Set(entries.flatMap(entry => {
    const o = entry.observation;
    return o?.actor === "resident" && (o.signal === "tv_on" || o.signal === "tv_off")
      ? [JSON.stringify([o.target, o.evidence.ref, o.evidence.offsetMs, o.signal])] : [];
  }));
  const groups: TraceSecond[] = [];
  const origin = entries[0]?.atMs ?? points[0]!.atMs;
  let lastDecision: string | undefined;
  for (const point of visible) {
    const time = !live && point.playback ? point.playback.seconds : (point.atMs - origin) / 1000;
    const second = Math.max(0, Math.floor(time));
    const add = (label: string, text: string) => {
      let group = groups.at(-1);
      if (!group || group.second !== second) {
        group = {second, lines: []};
        groups.push(group);
      }
      if (!group.lines.some(line => line.label === label && line.text === text)) group.lines.push({label, text});
    };
    const e = point.delivery;
    if (e) {
      const result = tv.get(e.id);
      const manual = e.recording && manualPower.has(JSON.stringify([e.device_id, e.recording.ref, e.recording.offsetMs, "tv_" + e.power]));
      if (result && !manual) {
        const delay = (result.elapsedMs / 1000).toLocaleString("ko-KR", {maximumFractionDigits: 2});
        add(W.traceVision, `TV ${W.power[result.power]} 확인 · 요청 후 ${delay}초`);
      } else if (e.topic === "/device/changes" && e.status === "observed" && e.power) {
        add(W.traceObservation, busMessage(e, deliveries));
      } else if (e.topic === "/device/command" || (e.topic === "/act/phone_changes" && e.to === "phone" && e.step_id)) {
        add(W.traceCommand, e.message);
      }
      continue;
    }
    const entry = journal.get(point.seq);
    if (!entry?.observation || entry.seq > visibleSeq) continue;
    const o = entry.observation;
    const label = o.evidence.medium === "simulated" ? W.source.simulated + " · " + W.signals[o.signal] :
      o.actor === "resident" && (o.signal === "tv_on" || o.signal === "tv_off") ? W.actors.resident + " · " + W.signals[o.signal] :
      o.signal === "cup_carried" && o.actor !== "performer" ? W.actors[o.actor] + " · " + W.signals[o.signal] : W.signals[o.signal];
    add(W.traceObservation, label);
    const d = entry.runtime.decision;
    if (d && d.id !== lastDecision && d.action !== "wait") add(W.traceDecision, W.actions[d.action]);
    lastDecision = d?.id;
  }
  return groups.slice(-3).reverse();
}

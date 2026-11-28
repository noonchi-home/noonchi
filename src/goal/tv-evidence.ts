import type { Body } from "../bus/index.js";
import type { ViewerEvidence } from "./tv-watch.js";

type Event = Body<"/goal/tv_evidence">;

export function manualViewer(e: ViewerEvidence, photo: { proof: { person_count: number } | null } | undefined, now: number, validUntil?: number) {
  if (!photo?.proof || validUntil == null || now > validUntil || !e.seen) return null;
  if (photo.proof.person_count > 0) return photo.proof.person_count === 1 && e.watch ? "watching" : "viewer_present";
  if (e.empty && e.photo !== null && e.since !== null) return "viewing_area_empty";
  return null;
}

export class TvEvidencePublisher {
  private readonly watched = new Set<string>();
  private readonly last = new Map<string, Event["signal"]>();
  constructor(private readonly send: (value: Event) => void) {}
  sample(device: string, signal: ReturnType<typeof manualViewer>, observed: number | null, since: number | null, rev: number) {
    if (!signal || observed === null || this.last.get(device) === signal) return;
    if (signal === "watching") this.watched.add(device);
    if (signal === "viewing_area_empty" && this.watched.delete(device) && since !== null) {
      this.send({ device_id: device, signal: "viewer_left", observed_ms: since, rev });
    }
    this.last.set(device, signal);
    this.send({ device_id: device, signal, observed_ms: observed, rev });
  }
}

import type { Body } from "../bus/index.js";
import type { ViewerEvidence } from "./tv-watch.js";

type Event = Body<"/goal/tv_evidence">;

export function manualViewer(e: ViewerEvidence, photo: { proof: { person_count: number; watching_tv?: string } | null } | undefined, now: number, validUntil?: number, device?: string) {
  // Watching describes the captured instant. Only a current, covered view may establish vacancy.
  if (device && photo?.proof?.person_count === 1 && photo.proof.watching_tv === device) return "watching";
  if (!photo?.proof || validUntil == null || now > validUntil || !e.seen) return null;
  if (photo.proof.person_count > 0) return photo.proof.person_count === 1 && e.watch ? "watching" : "viewer_present";
  if (e.empty && e.photo !== null && e.since !== null) return "viewing_area_empty";
  return null;
}

export class TvEvidencePublisher {
  private readonly watched = new Map<string, number>();
  private readonly last = new Map<string, { signal: Event["signal"]; at: number; source?: string }>();
  constructor(private readonly send: (value: Event) => void) {}
  sample(device: string, signal: ReturnType<typeof manualViewer>, observed: number | null, since: number | null, rev: number, source?: string) {
    if (!signal || observed === null) return;
    const prior = this.last.get(device);
    if (prior && observed <= prior.at) return;
    this.last.set(device, {signal, at:observed, source});
    if (prior?.source !== source) this.watched.delete(device);
    if (signal === "watching") this.watched.set(device, observed);
    if (prior?.source === source && prior?.signal === signal) return;
    if (signal === "viewing_area_empty") {
      const watchedAt = this.watched.get(device);
      this.watched.delete(device);
      if (watchedAt !== undefined && since !== null && since > watchedAt && since <= observed)
        this.send({ device_id: device, signal: "viewer_left", observed_ms: since, rev });
    }
    this.send({ device_id: device, signal, observed_ms: observed, rev });
  }
}

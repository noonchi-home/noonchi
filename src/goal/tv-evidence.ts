import type { Body } from "../bus/index.js";
import { NO_VIEWER_MS, type ViewerEvidence } from "./tv-watch.js";

type Event = Body<"/goal/tv_evidence">;

/** Compare only the original viewing position of someone World actually saw watching this TV. */
export class PicturedViewingPosition {
  private readonly watches = new Map<string,{source:string;times:Set<number>}>();
  private readonly positions = new Map<string,{stream:string;anchor:number;last:number;offset:number;since:number;sinceOffset:number;confirmed:boolean}>();

  vacant(device:string,source:string|undefined,now:number):boolean {
    const last=this.positions.get(device);
    return !!(source && this.watches.get(device)?.source===source && last?.confirmed && now>=last.last && now-last.last<=1000);
  }

  watching(device:string, at:number, source:string) {
    let seen=this.watches.get(device);
    if (seen?.source!==source) {
      this.positions.delete(device);
      this.watches.set(device,seen={source,times:new Set()});
    }
    seen.times.add(at);
    if (seen.times.size>64) seen.times.delete(seen.times.values().next().value!);
  }

  sample(photo:Body<"/world/viewing_position">,source:string):number|null {
    const seen=this.watches.get(photo.device);
    const prior=this.positions.get(photo.device);
    const same=prior?.stream===photo.stream && prior.anchor===photo.anchor_ms && seen?.source===source;
    if (same && (photo.observed_ms<=prior.last || photo.offset_ms<=prior.offset)) return null;
    if (seen?.source!==source || (!same && !seen.times.has(photo.anchor_ms)) || photo.reading!=="same_position_empty") {
      this.positions.delete(photo.device);
      return null;
    }
    const continuous=same && photo.offset_ms-prior.offset<=1000;
    const since=continuous ? prior.since : photo.observed_ms;
    const sinceOffset=continuous ? prior.sinceOffset : photo.offset_ms;
    const confirmed=photo.panel_matched && photo.offset_ms-sinceOffset>=NO_VIEWER_MS;
    this.positions.set(photo.device,{stream:photo.stream,anchor:photo.anchor_ms,last:photo.observed_ms,offset:photo.offset_ms,since,sinceOffset,confirmed});
    return confirmed ? since : null;
  }
}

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
  private readonly last = new Map<string, { signal: Event["signal"] | null; at: number; source?: string }>();
  constructor(private readonly send: (value: Event) => void) {}
  screenOff(device:string, observed:number, source:string) {
    const prior=this.last.get(device);
    if (!prior || prior.source!==source || observed<prior.at) return;
    this.last.set(device,{signal:null,at:observed,source});
    this.watched.delete(device);
  }
  /** The camera confirmed the registered screen on: a watching sent before that is sent again with the next watching photo of the same source,
   *  so learning sees watching while the TV is on (one lit photo makes watching, the TV power needs two). */
  screenOn(device:string, observed:number, source:string) {
    const prior=this.last.get(device);
    if (!prior || prior.source!==source || observed<prior.at || prior.signal!=="watching") return;
    this.last.set(device,{signal:null,at:observed,source});
  }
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

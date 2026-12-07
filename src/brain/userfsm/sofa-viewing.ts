import type { SofaViewingObservation, TvViewingEvidence } from "../../contract/userfsm.js";
import { FRESH_MS } from "../../world/vocab.js";
import type { Edge } from "./fsm.js";
import { SOFA_WATCH, WATCHING_TV } from "./labels.js";

export { DRINKING, SOFA_WATCH, WATCHING_TV } from "./labels.js";
export const WATCH_EDGE: Edge = { on: [SOFA_WATCH], action: "clear cup", to: WATCHING_TV };
export const watchingSignal = (trigger: string) => trigger === "tv on" || trigger === "sat down(sofa)" || trigger === SOFA_WATCH;

export function isWatchCleanup(edge: Edge): boolean {
  return edge.action === "clear cup"
    && (edge.on.some(watchingSignal) || (edge.when ?? []).some(watchingSignal));
}

export interface ApplianceTrigger {
  t: number;
  trigger: string;
  /** Present for a verified device signal. Generic and camera-only triggers have no power authority. */
  deviceId?: string;
  initial?: boolean;
}

export class SofaViewingGate {
  private readonly power = new Map<string, { on: boolean; t: number; onAt: number; offAt: number }>();
  private latest: SofaViewingObservation | undefined;
  private readonly darkAt = new Map<string, number>();
  private leftAt = -Infinity;

  device({ t, trigger, deviceId }: ApplianceTrigger): void {
    if (!deviceId || (trigger !== "tv on" && trigger !== "tv off")) return;
    const previous = this.power.get(deviceId);
    const on = trigger === "tv on";
    if (previous && (t < previous.t || (t === previous.t && !previous.on))) {
      if (!on) previous.offAt = Math.max(previous.offAt, t);
      return;
    }
    this.power.set(deviceId, { on, t, onAt: on && previous?.on ? previous.onAt : t, offAt: on ? previous?.offAt ?? -Infinity : t });
  }

  photo(photo: SofaViewingObservation): void {
    if (photo.observation.kind === "screen_off") {
      const device = photo.observation.device_id;
      this.darkAt.set(device, Math.max(photo.t, this.darkAt.get(device) ?? -Infinity));
      return;
    }
    if (!this.latest || photo.t > this.latest.t || (photo.t === this.latest.t && photo.observation.kind === "not_watching"))
      this.latest = photo;
  }

  left(t: number): void {
    this.leftAt = Math.max(this.leftAt, t);
  }

  evidence(t: number, drinkStarted: number): TvViewingEvidence | undefined {
    const photo = this.latest;
    if (!photo || photo.observation.kind !== "watching" || photo.t < drinkStarted || photo.t <= this.leftAt || t - photo.t > FRESH_MS) return;
    const { device_id, person_id } = photo.observation;
    const power = this.power.get(device_id);
    if (!power?.on || power.onAt > t || power.offAt >= photo.t || (this.darkAt.get(device_id) ?? -Infinity) >= photo.t) return;
    return { device_id, person_id, frame_id: photo.frame_id, power_on_ms: power.onAt, watching_ms: photo.t };
  }

  awaitingViewing(drinkStarted: number): boolean {
    return [...this.power.values()].some(power => power.on && power.onAt >= drinkStarted);
  }
}

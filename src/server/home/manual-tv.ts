import type { Body, Outbox } from "../../bus/index.js";
import type { PowerStamp } from "../../contract/devices.js";
import type { HouseholdOffer } from "../../contract/machines.js";

type Signal = Body<"/goal/tv_evidence">["signal"] | "tv_on" | "tv_off";
type Medium = "device" | "phone" | "simulated" | "video";
type Actor = "resident" | "agent" | "device" | "unknown";
type Decision = { id: string; action: string; target: string | null };

interface TvInput {
  scene: string; actor: Actor; target: string; signal: Signal; atMs: number;
  evidence: { ref: string; offsetMs: number; medium: Medium };
}
export interface LiveTvLearning {
  readonly session: string;
  readonly cursor: number;
  claimDispatch(id: string, at: number): boolean;
  observe(input: TvInput): { seq: number; live?: true; runtime: { decision: Decision | null } };
  latest(): { runtime: { decision: Decision | null } };
}

/** Camera observations may establish what the screen showed without a correlated actuator command. */
export function observedPower({ state, note }: Body<"/device/changes">) {
  const source = note.source;
  if (!source || source === "unknown") return null;
  const power = state.twin.power;
  if (power !== "on" && power !== "off") return null;
  const proof = state.vision?.evidence?.power;
  const stamp = note.power;
  const camera = (source === "camera" || source === "video") && state.vision?.applied;
  if (camera ? !proof?.explicit || state.vision?.twin.power !== power : stamp?.power !== power) return null;
  const observed = camera ? proof!.seenAt : Date.parse(state.readback?.at ?? state.updatedAt);
  if (!Number.isFinite(observed)) return null;
  return { power, source, observed, commandId:camera ? null : stamp?.command_id ?? null } as const;
}

export class ManualTv {
  private issued: { id: string; device: string; generation: number } | null = null;
  private readonly priorPower = new Map<string, { power: "on" | "off"; medium: Medium; observed: number }>();
  private readonly lastFrame = new Map<string, number>();
  constructor(private readonly o: {
    learning: LiveTvLearning; epoch: {boot: string; home: string}; now: () => number;
    videoAt: (captureMs: number) => { ref: string; offsetMs: number } | null;
    rev: () => number; stamp: (id: string) => PowerStamp | undefined; out: () => Pick<Outbox, "push"> | undefined;
  }) {}

  viewer(e: Body<"/goal/tv_evidence">, medium: "phone" | "video") {
    if (e.observed_ms < (this.lastFrame.get(e.device_id) ?? -Infinity)) return;
    this.lastFrame.set(e.device_id, e.observed_ms);
    this.record(e.device_id, e.signal, e.signal === "viewer_present" ? "unknown" : "resident", medium, e.observed_ms, e.rev);
  }

  power(device: string, power: "on" | "off", actor: Actor, medium: Medium, observed: number) {
    const before = this.priorPower.get(device);
    if (before && observed < before.observed) return;
    this.priorPower.set(device, {power, medium, observed});
    if (before?.power === power && before.medium === medium) return;
    this.record(device, power === "on" ? "tv_on" : "tv_off", actor, medium, observed, this.o.rev());
  }

  private record(device: string, signal: Signal, actor: Actor, medium: Medium, observed: number, rev: number) {
    const { learning, epoch } = this.o;
    const video = medium === "video" ? this.o.videoAt(observed) : null;
    if (medium === "video" && !video) return;
    const scene = video?.ref ?? ("live:" + epoch.boot);
    const evidence = video ? { ...video, medium } : { ref: scene, offsetMs: observed, medium };
    const before = learning.cursor;
    const previous = learning.latest().runtime.decision;
    const entry = learning.observe({ scene, atMs: this.o.now(), signal, target: device, actor, evidence });
    const decision = entry.runtime.decision;
    if (entry.seq <= before) return;
    if (this.issued && this.issued.device === device && (decision?.id !== this.issued.id || signal === "viewer_present" || signal === "watching" || signal === "tv_off")) {
      if (signal !== "tv_off")
        this.o.out()?.push("/brain/tv_intent", { op:"withdraw", id:this.issued.id, rev });
      this.issued = null;
    }
    if (!decision || decision.action !== "turn_off" || decision.target !== device || decision.id === previous?.id || this.issued) return;
    const stamp = this.o.stamp(device);
    const physical = this.priorPower.get(device);
    if (!entry.live || signal !== "viewing_area_empty" || medium !== "phone" || stamp?.power !== "on" ||
        !physical || physical.power !== "on" || (physical.medium !== "device" && physical.medium !== "phone") || !this.o.out()) return;
    if (!learning.claimDispatch(decision.id, this.o.now())) return;
    this.issued = { id:decision.id, device, generation:stamp.generation };
    this.o.out()?.push("/brain/tv_intent", { op:"offer", source:"manual_fsm", kind:"tv_off", id:decision.id,
      rev, until_ms:this.o.now()+12_000, target_id:device, goal_id:null });
  }

  permits(job: HouseholdOffer, empty: boolean): boolean {
    if (job.kind !== "tv_off" || job.source !== "manual_fsm" || !empty || !this.issued || this.issued.id !== job.id || this.issued.device !== job.target_id || this.o.now() >= job.until_ms) return false;
    const stamp = this.o.stamp(job.target_id);
    return stamp?.power === "on" && stamp.generation === this.issued.generation;
  }
}

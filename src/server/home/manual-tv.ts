import type { Body, Outbox } from "../../bus/index.js";
import type { PowerStamp } from "../../contract/devices.js";
import type { CameraInput, ManualEvidence } from "../../contract/manual-learning.js";
import { liveManualMedium } from "../../shared/manual-learning.js";
import type { HouseholdOffer } from "../../contract/machines.js";

type Signal = Body<"/goal/tv_evidence">["signal"] | "tv_on" | "tv_off";
type Actor = "resident" | "agent" | "device" | "unknown";
type Decision = { id: string; action: string; target: string | null };

interface TvInput {
  scene: string; actor: Actor; target: string; signal: Signal; atMs: number;
  evidence: ManualEvidence;
}
export interface LiveTvLearning {
  readonly session: string;
  readonly cursor: number;
  claimDispatch(id: string, at: number): boolean;
  observe(input: TvInput): { seq: number; live?: true; runtime: { decision: Decision | null } };
  latest(): { runtime: { decision: Decision | null } };
}

export class ManualTv {
  private issued: { id: string; device: string; generation: number } | null = null;
  private readonly priorPower = new Map<string, { power: "on" | "off"; medium: ManualEvidence["medium"]; observed: number }>();
  private readonly lastFrame = new Map<string, number>();
  constructor(private readonly o: {
    learning: LiveTvLearning; now: () => number;
    rev: () => number; stamp: (id: string) => PowerStamp | undefined; out: () => Pick<Outbox, "push"> | undefined;
  }) {}

  viewer(e: Body<"/goal/tv_evidence">, evidence: CameraInput["evidence"]) {
    if (!evidence || e.observed_ms < (this.lastFrame.get(e.device_id) ?? -Infinity)) return;
    this.lastFrame.set(e.device_id, e.observed_ms);
    this.record(e.device_id, e.signal, e.signal === "viewer_present" ? "unknown" : "resident", evidence, e.rev);
  }

  power(device: string, power: "on" | "off", actor: Actor, evidence: ManualEvidence, observed: number) {
    const {medium} = evidence;
    const before = this.priorPower.get(device);
    if (before && observed < before.observed) return;
    this.priorPower.set(device, {power, medium, observed});
    if (before?.power === power && before.medium === medium) return;
    this.record(device, power === "on" ? "tv_on" : "tv_off", actor, evidence, this.o.rev());
  }

  private record(device: string, signal: Signal, actor: Actor, evidence: ManualEvidence, rev: number) {
    const { learning } = this.o;
    const before = learning.cursor;
    const previous = learning.latest().runtime.decision;
    const entry = learning.observe({ scene:evidence.ref, atMs: this.o.now(), signal, target: device, actor, evidence });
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
    if (!entry.live || signal !== "viewing_area_empty" || !liveManualMedium(evidence.medium) || stamp?.power !== "on" ||
        !physical || physical.power !== "on" || !liveManualMedium(physical.medium) || !this.o.out()) return;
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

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
  observe(input: TvInput, run?: string): { seq: number; live?: true; videoRun?: string; runtime: { decision: Decision | null } };
  latest(): { runtime: { decision: Decision | null } };
}

export class ManualTv {
  private issued: { id: string; device: string; generation: number; run?: string } | null = null;
  private readonly priorPower = new Map<string, {
    power: "on" | "off"; medium: ManualEvidence["medium"]; ref: string; offset: number;
    observed: number; generation: number; run?: string;
  }>();
  private readonly watchedIn = new Map<string, string | undefined>();
  private readonly lastFrame = new Map<string, number>();
  constructor(private readonly o: {
    learning: LiveTvLearning; now: () => number;
    videoRun?: (input?: ManualEvidence) => string | undefined;
    rev: () => number; stamp: (id: string) => PowerStamp | undefined; out: () => Pick<Outbox, "push"> | undefined;
  }) {}

  viewer(e: Body<"/goal/tv_evidence">, evidence: CameraInput["evidence"]) {
    if (!evidence || e.observed_ms < (this.lastFrame.get(e.device_id) ?? -Infinity)) return;
    this.lastFrame.set(e.device_id, e.observed_ms);
    if (e.signal === "watching") this.watchedIn.set(e.device_id, this.o.videoRun?.(evidence));
    this.record(e.device_id, e.signal, e.signal === "viewer_present" ? "unknown" : "resident", evidence, e.rev);
  }

  power(device: string, power: "on" | "off", actor: Actor, evidence: ManualEvidence, observed: number, remoteOff = false) {
    const {medium, ref, offsetMs} = evidence;
    const before = this.priorPower.get(device);
    if (before && observed < before.observed) return;
    const run = this.o.videoRun?.(evidence);
    const sameSource = before?.medium === medium && before.ref === ref && before.run === run;
    const changed = before?.power !== power || !sameSource;
    this.priorPower.set(device, {power, medium, ref, offset:offsetMs, observed, run, generation:(before?.generation ?? 0) + Number(changed)});
    if (!changed) return;
    const residentOff = power === "off" && actor === "unknown" && remoteOff && sameSource && before?.power === "on" && before.offset < offsetMs;
    this.record(device, power === "on" ? "tv_on" : "tv_off", residentOff ? "resident" : actor, evidence, this.o.rev());
  }

  recordedStamp(device: string): PowerStamp | undefined {
    const seen = this.priorPower.get(device);
    if (seen?.run && seen.run === this.o.videoRun?.())
      return {power:seen.power,generation:seen.generation,command_id:null};
    return undefined;
  }

  private record(device: string, signal: Signal, actor: Actor, evidence: ManualEvidence, rev: number) {
    const { learning } = this.o;
    const before = learning.cursor;
    const previous = learning.latest().runtime.decision;
    const run = this.o.videoRun?.(evidence);
    const entry = learning.observe({ scene:evidence.ref, atMs: this.o.now(), signal, target: device, actor, evidence }, run);
    const decision = entry.runtime.decision;
    if (entry.seq <= before) return;
    if (this.issued && this.issued.device === device && (decision?.id !== this.issued.id || signal === "viewer_present" || signal === "watching" || signal === "tv_off")) {
      if (signal !== "tv_off")
        this.o.out()?.push("/brain/tv_intent", { op:"withdraw", id:this.issued.id, rev });
      this.issued = null;
    }
    if (!decision || decision.action !== "turn_off" || decision.target !== device || decision.id === previous?.id || this.issued) return;
    const stamp = run ? this.recordedStamp(device) : this.o.stamp(device);
    const seen = this.priorPower.get(device);
    const eligible = run ? entry.videoRun === run && this.watchedIn.get(device) === run :
      entry.live && liveManualMedium(evidence.medium) && seen && liveManualMedium(seen.medium);
    if (!eligible || signal !== "viewing_area_empty" || stamp?.power !== "on" || seen?.power !== "on" || !this.o.out()) return;
    if (!learning.claimDispatch(decision.id, this.o.now())) return;
    this.issued = { id:decision.id, device, generation:stamp.generation, run };
    this.o.out()?.push("/brain/tv_intent", { op:"offer", source:"manual_fsm", kind:"tv_off", id:decision.id,
      rev, until_ms:this.o.now()+12_000, target_id:device, goal_id:null });
  }

  permits(job: HouseholdOffer, empty: boolean): boolean {
    if (job.kind !== "tv_off" || job.source !== "manual_fsm" || !empty || !this.issued || this.issued.id !== job.id || this.issued.device !== job.target_id || this.o.now() >= job.until_ms) return false;
    if (this.issued.run !== this.o.videoRun?.()) return false;
    const stamp = this.issued.run ? this.recordedStamp(job.target_id) : this.o.stamp(job.target_id);
    return stamp?.power === "on" && stamp.generation === this.issued.generation;
  }
}

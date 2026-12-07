import { z } from "zod";
import type { JudgmentStore } from "../src/contract/userfsm.js";

const judgmentInput = z.object({
  observed_ms: z.number(), trigger: z.string(), evidence: z.record(z.string(), z.string()).optional(),
  said: z.string().optional(), said_states: z.array(z.string()).optional(),
});
const receipt = z.object({
  topic: z.literal("/userfsm/happened"), to: z.literal("recorder"), observed_ms: z.number(),
  recording: z.object({ ref: z.string(), offsetMs: z.number().int().nonnegative() }),
});
const abstain = JSON.stringify({ state: [], trigger: "none" });

export class ArchivedPhotoJudgments implements JudgmentStore {
  private readonly answers = new Map<number, string>();
  exact = 0;
  fallback = 0;

  constructor(private readonly ref: string, judgments: unknown, deliveries: unknown[]) {
    const byTime = new Map(judgmentInput.array().parse(judgments).map(row => [row.observed_ms, row]));
    for (const input of deliveries) {
      const r = receipt.safeParse(input);
      if (!r.success || r.data.recording.ref !== ref) continue;
      const row = byTime.get(r.data.observed_ms);
      if (!row || row.trigger === "Timeout") continue;
      const { offsetMs } = r.data.recording;
      const raw = JSON.stringify({ state: row.said_states ?? row.said ?? [], trigger: row.trigger, evidence: row.evidence });
      const prior = this.answers.get(offsetMs);
      if (prior && prior !== raw) throw Error(`Conflicting predictor input at ${offsetMs} ms`);
      this.answers.set(offsetMs, raw);
    }
  }

  get(ref: string, key: string, offsetMs: number) {
    if (ref !== this.ref) return undefined;
    const raw = this.answers.get(offsetMs);
    if (raw) this.exact++;
    else this.fallback++;
    return { key, offsetMs, raw: raw ?? abstain, latencyMs: 0 };
  }

  put(): never {
    throw Error("Archived predictor inputs are read-only");
  }
}

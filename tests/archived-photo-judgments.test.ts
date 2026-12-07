import { describe, expect, it } from "vitest";
import { ArchivedPhotoJudgments } from "../scripts/archived-photo-judgments.js";

const ref = "sha256:" + "a".repeat(64);
const evidence = { class: "person", attribute: "place", to: "not_visible" };
const changed = { observed_ms: 2_000, trigger: "person disappeared", evidence, said: "watching_tv done" };
const timeout = { observed_ms: 3_000, trigger: "Timeout" };
const delivery = (observed_ms: number, offsetMs: number) => ({
  topic: "/userfsm/happened", to: "recorder", observed_ms, recording: { ref, offsetMs },
});

describe("archived film predictor inputs", () => {
  it("reuses only the same source photo and leaves timing and actions to the current runner", () => {
    const store = new ArchivedPhotoJudgments(ref, [changed, timeout], [delivery(2_000, 1_000), delivery(3_000, 2_000)]);
    expect(JSON.parse(store.get(ref, "fresh prompt hash", 1_000)!.raw)).toEqual({
      state: "watching_tv done", trigger: "person disappeared", evidence,
    });
    expect(JSON.parse(store.get(ref, "another prompt hash", 1_001)!.raw)).toEqual({ state: [], trigger: "none" });
    expect(JSON.parse(store.get(ref, "expired archived timer", 2_000)!.raw)).toEqual({ state: [], trigger: "none" });
    expect(store.get("sha256:" + "b".repeat(64), "other film", 1_000)).toBeUndefined();
  });

  it("rejects conflicting judgments attributed to one source photo", () => {
    expect(() => new ArchivedPhotoJudgments(ref, [changed, { ...changed, observed_ms: 2_001, trigger: "none" }],
      [delivery(2_000, 1_000), delivery(2_001, 1_000)])).toThrow("Conflicting predictor input at 1000 ms");
  });
});

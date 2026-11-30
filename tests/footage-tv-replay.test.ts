import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ManualLearning } from "../src/brain/manual/store.js";
import { copyResidentAtVersion, replayFootageTv } from "../scripts/footage-tv-replay.js";
import type { FootageVisionResult } from "../scripts/footage-vision.js";

type Fact = FootageVisionResult["observations"][number];
const pts = [900, 1100, 3400, 6700, 7800];
function row(signal: Fact["signal"], frame: number): Fact {
  const acts = signal === "watching" || signal === "viewer_left";
  return { signal, frame, fromFrame: frame, ptsMs: pts[frame], fromPtsMs: pts[frame], target: "tracked-screen-1",
    actor: acts ? "resident" : "unknown", actorId: acts ? "tracked-person-1" : null, confidence: "clear", evidence: signal };
}
const sequence = () => [row("tv_on", 0), row("watching", 1), row("viewer_left", 2), row("viewing_area_empty", 3), row("tv_off", 4)];

function learn(store: ManualLearning) {
  const signals = ["tv_on", "watching", "viewer_left", "viewing_area_empty", "tv_off"] as const;
  for (const [i, signal] of signals.entries()) store.observe({ atMs: i + 1, actor: "resident", signal, scene: "01", target: "tv",
    evidence: { medium: "video", ref: "01", offsetMs: i } }, false);
  expect(store.reflect("reflection-01", store.cursor, 9).versions.fsm).toBe(1);
}

it("retains the resident’s V1 and records a real bus receipt at the source-time vacancy, separately from observed off", async () => {
  const temp = mkdtempSync(join(tmpdir(), "footage-tv-"));
  const source = join(temp, "resident.sqlite"), copy = join(temp, "replay.sqlite");
  const original = new ManualLearning(source, "resident", "home");
  try {
    learn(original);
    const base = original.cursor;
    original.observe({ signal: "tv_on", atMs: 50, actor: "unknown", target: "tv", scene: "other",
      evidence: { ref: "other", offsetMs: 2, medium: "video" } }, false);
    const originalState = original.snapshot();
    expect(await copyResidentAtVersion(source, copy, "home", "resident", 1)).toBe(base);
    const store = new ManualLearning(copy, "resident", "home");
    try {
      const result = await replayFootageTv(store, "tv", "02", pts, sequence());
      expect(result.baseSeq).toBe(base);
      const receipt = result.commandReceipts[0];
      expect(result.commandReceipts).toHaveLength(1);
      expect(receipt).toMatchObject({ from: "devices", to: "act", topic: "/device/result", frame: 3, offsetMs: 5800,
        disposition: "recording_received", status: "unknown", device_id: "tv" });
      expect(result.timing).toEqual([{ commandId: receipt.command_id, receiptFrame: 3, receiptOffsetMs: 5800,
        observedOffFrame: 4, observedOffOffsetMs: 6900, observedOffMinusReceiptMs: 1100 }]);
      expect(result.deliveries).toEqual(expect.arrayContaining([
        expect.objectContaining({ topic: "/goal/tv_evidence", from: "goal", to: "brain", frame: 3 }),
        expect.objectContaining({ topic: "/brain/tv_intent", from: "brain", to: "manager", task_id: receipt.command_id }),
        expect.objectContaining({ topic: "/manager/directive", from: "manager", to: "act", task_id: receipt.command_id }),
        expect.objectContaining({ topic: "/device/command", from: "act", to: "devices", command_id: receipt.command_id, frame: 3 }),
        expect.objectContaining({ topic: "/device/changes", frame: 4, offsetMs: 6900, state_source: "video", power: "off", status: "observed" }),
      ]));
      expect(result.deliveries.some(e => e.status === "confirmed" || e.status === "done")).toBe(false);
      expect(original.snapshot()).toEqual(originalState);
    } finally { store.close(); }
  } finally { original.close(); rmSync(temp, { recursive: true, force: true }); }
});

it.each(["missing-empty", "uncertain-empty", "other-seat", "other-resident", "already-off"])(
  "keeps the recording receiver silent with %s", async scenario => {
    const store = new ManualLearning(":memory:", "resident", "home");
    try {
      learn(store);
      const sequence02 = sequence();
      if (scenario === "missing-empty") sequence02.splice(3, 1);
      if (scenario === "uncertain-empty") sequence02[3].confidence = "uncertain";
      if (scenario === "other-seat") sequence02[3].target = "another-tv";
      if (scenario === "other-resident") sequence02[2].actorId = "another-person";
      if (scenario === "already-off") sequence02[4] = row("tv_off", 3);
      const result = await replayFootageTv(store, "tv", "02", pts, sequence02);
      expect(result.commandReceipts).toEqual([]);
      expect(result.deliveries.some(e => e.topic === "/device/command")).toBe(false);
    } finally { store.close(); }
  },
);

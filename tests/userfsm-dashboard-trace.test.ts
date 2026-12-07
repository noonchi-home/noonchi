import { expect, it } from "vitest";
import { HomeTrace } from "../src/server/home/trace.js";
import { traceEnglish } from "../ui/src/dashboard/english.js";

it("records the evidence for a drinking trigger and the resulting state for the dashboard", () => {
  const trace = new HomeTrace("drinking", () => 5000, () => {});
  trace.userFsm({
    observed_ms: 3000,
    trigger: "drinking started",
    rejected: [],
    state: "drinking ongoing",
    evidence: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" },
    happened: [{ t: 3000, kind: "move", trigger: "drinking started", from: "idle", to: "drinking ongoing" }],
  });

  expect(trace.snapshot().rows.map(row => ({ kind: row.kind, ...traceEnglish(row) }))).toMatchObject([
    {
      kind: "AGENT",
      name: "Trigger",
      input: { parts: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" } },
      output: "drinking started",
    },
    {
      kind: "AGENT",
      name: "State",
      input: { tokens: [{ value: "drinking started" }] },
      output: "drinking ongoing",
    },
  ]);
});

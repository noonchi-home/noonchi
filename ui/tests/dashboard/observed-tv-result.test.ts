import { describe, expect, it } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { latestTvResult, observedTvResults } from "../../src/dashboard/observed-tv-result";

const epoch = 1796016662539;
const clip = "sha256:" + "a".repeat(64);
const on: StoredNodeDelivery = { event: "node_delivery", id: 1, session: "resident", seq: 7,
  from: "devices", to: "brain", topic: "/device/changes", device_id: "tv_living", message: "TV 켜짐",
  issued_ms: epoch + 20970, received_ms: epoch + 20970, observed_ms: epoch + 20970,
  recording: { ref: clip, offsetMs: 20970 }, power: "on", state_source: "video", status: "observed" };
const command: StoredNodeDelivery = { event: "node_delivery", id: 7, session: on.session, seq: 11,
  from: "act", to: "devices", topic: "/device/command", device_id: on.device_id,
  issued_ms: epoch + 38405, received_ms: epoch + 38405, status: "requested", command_id: "request-1", message: "TV 끄기 요청" };
const ack: StoredNodeDelivery = { ...command, id: 8, from: "devices", to: "act", topic: "/device/result",
  message: "가전 명령 결과", status: "unknown", disposition: "recording_received" };
const off: StoredNodeDelivery = { ...on, id: 10, seq: 11, message: "TV 꺼짐", power: "off",
  issued_ms: epoch + 44673, received_ms: epoch + 44673, observed_ms: epoch + 44673,
  recording: { ref: clip, offsetMs: 44673 } };

describe("TV power seen after a command", () => {
  it("reports the first filmed transition and the actual 6.268 s interval in take 02", () => {
    const events = [on, command, ack];
    expect(observedTvResults(events).size).toBe(0);
    expect([...observedTvResults([...events, off, { ...off, id: 11, to: "world" }])])
      .toEqual([[10, { power: "off", elapsedMs: 6268, requestId: "request-1" }]]);
  });

  it("recognizes a live camera seeing a previously off TV turn on", () => {
    const before: StoredNodeDelivery = { ...on, power: "off", state_source: "camera", status: "confirmed", recording: undefined };
    const after: StoredNodeDelivery = { ...off, power: "on", state_source: "camera", status: "confirmed", recording: undefined };
    expect([...observedTvResults([before, { ...command, message: "TV 켜기 요청" }, after])])
      .toEqual([[10, { power: "on", elapsedMs: 6268, requestId: "request-1" }]]);
  });

  it("requires a matching session, device, visible change and independently received video command", () => {
    const cases: StoredNodeDelivery[][] = [
      [on, off], [command, ack, off], [on, command, off], [off, command, ack, { ...off, id: 12 }],
      [on, command, { ...ack, command_id: "other" }, off], [on, command, { ...ack, status: "failed" }, off],
      [on, command, { ...ack, disposition: "already_set" }, off], [on, command, ack, { ...off, device_id: "tv_other" }],
      [on, command, ack, { ...off, session: "other" }], [on, command, ack, { ...off, state_source: "twin", status: "simulated" }],
      [on, command, ack, { ...off, recording: { ref: "other", offsetMs: 44673 } }],
      [on, command, ack, { ...off, observed_ms: command.received_ms - 1 }],
      [on, command, ack, { ...off, observed_ms: off.received_ms + 1 }],
      [on, command, ack, { ...off, recording: { ref: clip, offsetMs: 1000 } }],
      [on, command, ack, { ...command, id: 9, command_id: "another" }, off],
      [on, command, ack, { ...off, id: 9, state_source: "relay", status: "confirmed" }, off],
      [on, command, ack, { ...off, command_id: "other" }],
    ];
    for (const events of cases) expect([...observedTvResults(events)]).toEqual([]);
  });
});

describe("TV result for the latest device delivery", () => {
  it("finds the result when the same sighting reaches world and goal after brain (take 02: 742·743·744)", () => {
    const sight = [{ ...off, to: "world" }, { ...off, id: 11, to: "brain" }, { ...off, id: 12, to: "goal" }];
    expect(latestTvResult([on, command, ack, ...sight])).toEqual({ device: "tv_living", power: "off", elapsedMs: 6268, requestId: "request-1" });
  });

  it("has no result before the sighting, after a newer command, or for a later unrelated change", () => {
    expect(latestTvResult([on, command, ack])).toBeUndefined();
    expect(latestTvResult([on, command, ack, off, { ...command, id: 13, command_id: "request-2" }])).toBeUndefined();
    const later = { ...off, id: 14, power: "on" as const, observed_ms: epoch + 49673, received_ms: off.received_ms + 5000,
      issued_ms: off.issued_ms + 5000, recording: { ref: clip, offsetMs: 49673 } };
    expect(latestTvResult([on, command, ack, off, later])).toBeUndefined();
  });
});

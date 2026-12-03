// 관찰 흐름이 집 상태로 보내는 눈(로봇 자리)은 walkEye(서버: 폰 눈 사건과 같은 걷기 격자 맞춤, src/server/home/walking.ts)를 지난다.
// 자리만 바뀌고 방향 · 높이 · 기울기는 그대로다.
import { describe, expect, it } from "vitest";
import type { EyeEvent } from "../src/contract/events.js";
import type { SceneInput } from "../src/contract/world.js";
import type { VlmClient } from "../src/infer/vlm.js";
import { ObservationPipeline } from "../src/observe/pipeline.js";
import { ScriptedDetector } from "./helpers/detectors.js";

const EYE: EyeEvent = { position: [10.316, 3.501], height_m: 1.2, yaw_deg: 117, pitch_deg: -11.5, tracking: "ok", at: "2026-12-03T00:00:00.000Z" };

async function eyesSent(walkEye?: (p: [number, number]) => [number, number]) {
  const sent: SceneInput[] = [];
  const vlm = { model: "v", json: async () => ({ value: { relations: [] }, costUsd: 0, model: "v", attempts: 1 }) } as unknown as VlmClient;
  const p = new ObservationPipeline({
    config: { engineMs: 1000, vlmMaxInflight: 1, vlmTimeoutMs: 5000, detectQueueMax: 8, keepMs: 20_000 },
    detector: new ScriptedDetector(() => []), vlm, emit: () => {}, walkEye,
    world: { send: (i) => { sent.push(i); }, closerIds: async () => "closed", view: () => null },
  });
  p.onEngine(Buffer.from([0xff, 0xd8, 1]), { kind: "engine", width: 480, height: 360, captured_at: 1000, time_err_ms: 0 }, EYE, null, 1005);
  await p.idle();
  await p.close();
  return sent.filter((i): i is Extract<SceneInput, { kind: "eye" }> => i.kind === "eye").map((i) => i.eye);
}

describe("집 상태 눈 걷기 격자 맞춤", () => {
  it("walkEye가 있으면 눈 자리만 그 자리로 보내고 방향 · 높이 · 기울기는 그대로", async () => {
    expect(await eyesSent(() => [10.5, 3.3])).toEqual([{ position: [10.5, 3.3], height_m: 1.2, yaw_deg: 117, pitch_deg: -11.5 }]);
  });
  it("walkEye가 없으면 받은 자리 그대로", async () => {
    expect(await eyesSent()).toEqual([{ position: [10.316, 3.501], height_m: 1.2, yaw_deg: 117, pitch_deg: -11.5 }]);
  });
});

// 키워드 실험 모드(VLM_FACTS_ONLY=1, 석준 PR #6)와 기본 길(장면 그래프)이 한 관찰 흐름에 같이 산다:
// 키워드 모드는 PR #6 지시문·스키마·사진 앞 글로 묻고 그 답(자세 관계·사람 → 물건 관계 값)을 /perception/scene에 그대로 낸다. 기본은 장면 그래프로 묻는다.
import { describe, expect, it } from "vitest";
import { BusNode, MemoryBus, VirtualClock, type TopicName } from "../src/bus/index.js";
import type { VlmClient } from "../src/infer/vlm.js";
import { startPerceptionNode } from "../src/observe/index.js";
import { loadObserveConfig, ObservationPipeline } from "../src/observe/pipeline.js";
import { graphText, KEYWORD_SCENE_JSON_SCHEMA, KEYWORD_SCENE_PROMPT, SCENE_PROMPT } from "../src/observe/scene.js";
import { settle } from "../src/record/replay.js";
import { ScriptedDetector, det } from "./helpers/detectors.js";

const EPOCH = { boot: "b1", home: "h#1" };
const cup = det("cup", 0.8, [230, 170, 20, 10], 41);
const person = det("person", 0.9, [150, 20, 120, 330], 0);
const KEYWORD_ANSWER = { scene: "kitchen", summary: "A person drinks from a cup.", objects: [],
  observations: [{ object_id: "d1", state: "sitting_on.chair" }, { object_id: "d2", state: "drinking_from" }],
  household: { seats: "unknown", people: [], dining_food: "unknown" } };
const GRAPH_ANSWER = graphText([{ subject: "d1", relation: "sitting_on", object: "chair", place: "kitchen" }]);

async function run(keyword: boolean) {
  const bus = new MemoryBus({ warn: () => {} });
  const clock = new VirtualClock(10_000);
  const perception = await startPerceptionNode({ bus, epoch: EPOCH, clock, log: () => {} });
  const probe = new BusNode({ name: "recorder", bus, epoch: EPOCH, clock, log: () => {} });
  const got: unknown[] = [];
  probe.on("/perception/scene" as TopicName, (b) => { got.push(b); });
  await probe.prepare();
  for (const n of [perception.node, probe]) n.start();
  const asked: { prompt: string; schema: { name: string; schema: unknown }; captions?: string[] }[] = [];
  const vlm = { model: "v", json: async (q: { prompt: string; schema: { name: string; schema: unknown }; captions?: string[]; parse: (t: string) => unknown }) => {
    asked.push(q);
    return { value: q.parse(q.schema.name === "scene_graph" ? GRAPH_ANSWER : JSON.stringify(KEYWORD_ANSWER)), costUsd: 0, model: "v", attempts: 1 };
  } } as unknown as VlmClient;
  const p = new ObservationPipeline({
    config: { engineMs: 1000, vlmMaxInflight: 4, vlmTimeoutMs: 5000, detectQueueMax: 8, keepMs: 20_000, ...(keyword ? { keyword: true } : {}) },
    detector: new ScriptedDetector(() => [person, cup]), vlm, world: perception.port, emit: () => {}, onSeen: (e) => perception.seen(e),
  });
  p.onEngine(Buffer.from([0xff, 0xd8, 1]), { kind: "engine", width: 480, height: 360, captured_at: 1000, time_err_ms: 0 }, null, null, 1005);
  await p.idle();
  await settle(bus, [perception.node, probe]);
  await p.close();
  return { asked, scenes: got.filter((b): b is { kind: "scene"; scene: { observations: unknown[] } } => (b as { kind: string }).kind === "scene") };
}

describe("키워드 실험 모드와 기본 장면 그래프", () => {
  it("VLM_FACTS_ONLY=1이면 키워드 실험 모드다", () => {
    expect(loadObserveConfig({ VLM_FACTS_ONLY: "1" }).keyword).toBe(true);
    expect(loadObserveConfig({}).keyword).toBeUndefined();
  });

  it("키워드 실험 모드는 PR #6 키워드 지시문·스키마·사진 앞 글로 묻고, 자세 관계·사람 → 물건 관계 값을 /perception/scene에 낸다", async () => {
    const { asked, scenes } = await run(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ prompt: KEYWORD_SCENE_PROMPT, schema: { name: "scene_observation", schema: KEYWORD_SCENE_JSON_SCHEMA }, captions: ["Photo 1 of 1, t-0s (latest)"] });
    expect(scenes.map((s) => s.scene.observations)).toEqual([[{ object_id: "d1", state: "sitting_on.chair" }, { object_id: "d2", state: "drinking_from" }]]);
  });

  it("기본은 장면 그래프로 묻는다", async () => {
    const { asked, scenes } = await run(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ prompt: SCENE_PROMPT, schema: { name: "scene_graph" } });
    expect(scenes).toHaveLength(1);
  });
});

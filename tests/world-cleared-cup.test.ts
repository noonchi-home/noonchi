import { afterEach, expect, it } from "vitest";
import { startFakeOpenAI, type FakeServer } from "../scripts/fake-openai.js";
import { VlmClient } from "../src/infer/vlm.js";
import { askSceneGraph } from "../src/observe/scene.js";
import { sha256 } from "../src/observe/ring.js";
import { activeClearedCup, clearedCupLine, nextClearedCup, type ClearedCupState } from "../src/world/index.js";
import type { EngineFrame, SceneObservation } from "../src/contract/observe.js";

let fake: FakeServer | undefined;
afterEach(async () => { await fake?.close(); fake = undefined; });

const answer = (household: Partial<NonNullable<SceneObservation["household"]>>, observations: SceneObservation["observations"] = [],
  objects: SceneObservation["objects"] = []): SceneObservation => ({ observations, objects,
  household: { seats: "unknown", people: [], dining_food: "unknown", ...household } });
const cup = { id: "v1", det: null, cls: "cup", box: { x: .2, y: .2, w: .1, h: .1 } };
const onTable = answer({ cup_on_dining_table: "v1" }, [{ object_id: "v1", state: "on_table" }], [cup]);
const inSink = answer({}, [{ object_id: "v1", state: "in_sink" }], [cup]);
const empty = answer({ people: [{ id: "d1", attention: "elsewhere" }] });
const held = answer({}, [{ object_id: "v1", state: "in_hand" }], [cup]);

const replay = (photos: [SceneObservation, number][]) =>
  photos.reduce<ClearedCupState>((state, [scene, at]) => nextClearedCup(state, scene, at), { tableAt: null, cleared: null });

it("치운 기억은 컵이 싱크대에 놓인 뒤에만 있고, 식탁에서 본 컵이면 식탁에서 치웠다고 쓴다", () => {
  expect(activeClearedCup(replay([[onTable, 1_000], [empty, 2_000]]), 3_000)).toBeNull();
  const fromTable = replay([[onTable, 1_000], [inSink, 20_000], [empty, 50_000]]);
  expect(clearedCupLine(activeClearedCup(fromTable, 60_000)!, 60_000))
    .toBe("A cup that had been on the dining table was put in the kitchen sink 40 s ago.");
  const seenInSink = replay([[inSink, 2_000], [empty, 16_000]]);
  expect(clearedCupLine(activeClearedCup(seenInSink, 20_000)!, 20_000)).toBe("A cup has been in the kitchen sink for 18 s.");
  expect(clearedCupLine(activeClearedCup(seenInSink, 20_000)!, 20_000, true))
    .toBe("A cup has been in the kitchen sink for 18 s. The photo captured_at_ms=2000 shows it in the sink.");
});

it("컵이 식탁에 돌아오거나 손에 들리거나 5분이 지나면 기억을 지운다", () => {
  const cleared = replay([[onTable, 1_000], [inSink, 20_000]]);
  expect(activeClearedCup(nextClearedCup(cleared, onTable, 30_000), 31_000)).toBeNull();
  expect(activeClearedCup(nextClearedCup(cleared, held, 30_000), 31_000)).toBeNull();
  expect(activeClearedCup(cleared, 20_000 + 300_000)).not.toBeNull();
  expect(activeClearedCup(cleared, 20_000 + 300_001)).toBeNull();
});

const frame = (id: string, at: number): EngineFrame => {
  const jpeg = Buffer.from([0xff, 0xd8, at % 250]);
  return { id, capturedAtMs: at, latestAtMs: at, jpeg, sha256: sha256(jpeg), width: 480, height: 360, eye: null, view: null };
};

it("치운 기억이 있을 때만 VLM 질문에 그 한 줄을 붙인다", async () => {
  fake = await startFakeOpenAI({ reply: () => JSON.stringify({ relations: [] }) });
  const vlm = new VlmClient({ baseUrl: `${fake.url}/v1`, model: "m", apiKey: "", extraBody: {} });
  const texts = () => ((fake!.requests.at(-1)!.body.messages as { content: { type: string; text?: string }[] }[])[0]!.content)
    .filter(p => p.type === "text").map(p => p.text!);
  await askSceneGraph(vlm, [frame("e1", 5_000)], []);
  expect(texts().some(t => t.startsWith("Memory:"))).toBe(false);
  const line = "A cup that had been on the dining table was put in the kitchen sink 40 s ago.";
  await askSceneGraph(vlm, [frame("e2", 6_000)], [], undefined, undefined, line);
  expect(texts()).toContain("Memory: " + line);
});

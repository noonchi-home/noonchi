import { afterEach, describe, expect, it } from "vitest";
import { startFakeOpenAI, type FakeServer } from "../scripts/fake-openai.js";
import { VlmClient } from "../src/infer/vlm.js";
import { createInference } from "../src/infer/inference.js";
import { askSceneGraph, CLOSER_NOTE, graphSchema, graphText, parseGraph, SCENE_PROMPT } from "../src/observe/scene.js";
import { ATTRIBUTE_VALUES, GRAPH_ACTOR, RELATIONS, ROOMS, VLM_SKIP } from "../src/world/vocab.js";
import { sha256 } from "../src/observe/ring.js";
import type { EngineFrame } from "../src/contract/observe.js";

let fake: FakeServer | undefined;
afterEach(async () => { await fake?.close(); fake = undefined; });
const frameAt = (id: string, capturedAtMs: number, jpeg: Buffer): EngineFrame =>
  ({ id, capturedAtMs, latestAtMs: capturedAtMs, jpeg, sha256: sha256(jpeg), width: 480, height: 360, eye: null, view: null });
type Part = { type: string; text?: string; image_url?: { url: string } };
const dets = [{ id: "d1", class: "person", box: [10, 20, 100, 200] as [number, number, number, number], score: 0.9 },
  { id: "d2", class: "cup", box: [120, 160, 30, 30] as [number, number, number, number], score: 0.8 }];
type Schema = { properties: { relations: { items: { properties: Record<string, { enum: (string | number)[] }> } } } };

describe("VLM 장면 그래프 질문", () => {
  it("답의 관계 꼴은 (주어 s, 관계 번호 r, 대상 o, 장소 번호 p)이고 값은 모두 낱말장(src/world/vocab.ts) 번호와 그 사진 감지 번호에서 나온 enum이다", () => {
    const schema = graphSchema(dets) as unknown as Schema & Record<string, unknown>;
    const item = schema.properties.relations.items.properties;
    expect(Object.keys(schema.properties)).toEqual(["tv_attention", "relations"]);
    expect(Object.keys(item)).toEqual(["s", "r", "o", "p"]);
    const relations = [...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES)];
    expect(item.r!.enum).toEqual(relations.map((_, i) => i + 1));
    expect(item.p!.enum).toEqual(Object.keys(ROOMS).map((_, i) => i + 1));
    // 질문 글이 번호마다 낱말을 적는다
    relations.forEach((w, i) => expect(SCENE_PROMPT).toContain(`${i + 1} ${w}`));
    Object.keys(ROOMS).forEach((w, i) => expect(SCENE_PROMPT).toContain(`${i + 1} ${w}`));
    expect(item.s!.enum).toEqual(expect.arrayContaining(["d1", "d2", "cup_1", "person_1", GRAPH_ACTOR.id, "dining_table"]));
    expect(item.o!.enum).toEqual(expect.arrayContaining(["d1", "d2", "cup_2", GRAPH_ACTOR.id, "sink", "none"]));
    expect(JSON.stringify(schema)).not.toMatch(/summary|"scene"|"type":"string"(?!,"enum")/);
  });

  it("낱말장 밖 관계·장소와 그 사진에 없는 감지 번호는 거절한다", () => {
    const ok = { subject: "d1", relation: "holding", object: "d2", place: "living_room" };
    // 보내는 꼴: 관계·방은 1부터 번호(holding 1, living_room 1)
    expect(graphText([ok])).toBe('{"relations":[{"s":"d1","r":1,"o":"d2","p":1}]}');
    expect(parseGraph(graphText([ok, ok]), dets)).toEqual({ relations: [ok] });
    for (const bad of [{ ...ok, relation: "drinks_from" }, { ...ok, place: "table" }, { ...ok, object: "d9" }, { ...ok, subject: "a person" }])
      expect(() => parseGraph(graphText([bad]), dets), JSON.stringify(bad)).toThrow();
    expect(() => parseGraph(JSON.stringify({ relations: [], summary: "x" }), dets)).toThrow();
    // 낱말 꼴·번호 밖 값도 거절한다
    expect(() => parseGraph(JSON.stringify({ relations: [ok] }), dets)).toThrow();
    expect(() => parseGraph(JSON.stringify({ relations: [{ s: "d1", r: 99, o: "d2", p: 1 }] }), dets)).toThrow();
    // 감지에 없는 책·리모컨도 이름으로 부를 수 있다(컵으로 부르지 않게)
    expect(parseGraph(graphText([{ subject: "d1", relation: "holding", object: "book_1", place: "living_room" }, { subject: "remote_1", relation: "placed_on", object: "couch", place: "living_room" }]), dets).relations).toHaveLength(2);
  });

  it("질문 글은 낱말 설명을 낱말장에서 싣고 자유 문장을 요구하지 않는다", () => {
    for (const [k, v] of Object.entries(RELATIONS)) { expect(SCENE_PROMPT).toContain(`${k} (`); expect(SCENE_PROMPT).toContain(`: ${v.hint}`); }
    expect(SCENE_PROMPT).toContain(VLM_SKIP);
    expect(SCENE_PROMPT).not.toMatch(/summary|one or two short sentences/i);
    // 시연자 팔·손만 감지된 사람 감지는 camera_holder로 부른다(04 싱크대 장면에서 팔이 person으로 잡혔다)
    expect(SCENE_PROMPT).toContain("If a person detection shows only the camera holder's own arm or hand, name it camera_holder");
  });

  it("최근 사진을 오래된 것부터 촬영 시각과 함께 보내고, 감지 목록과 치운 컵 기억 줄을 붙여 관계만 받는다", async () => {
    fake = await startFakeOpenAI({ reply: () => graphText([{ subject: "d1", relation: "holding", object: "d2", place: "living_room" }]) });
    const vlm = new VlmClient({ baseUrl: `${fake.url}/v1`, model: "m", apiKey: "", extraBody: {} });
    const frames = [0, 1, 2].map((i) => frameAt(`e${i + 1}`, 10_000 + i * 2000, Buffer.from([0xff, 0xd8, i])));
    const r = await askSceneGraph(vlm, frames, dets, undefined, undefined, "A cup was put in the kitchen sink.");
    expect(r.graph).toEqual({ relations: [{ subject: "d1", relation: "holding", object: "d2", place: "living_room" }] });
    const body = fake.requests.at(-1)!.body;
    expect(body.response_format.json_schema.name).toBe("scene_graph");
    const content = (body.messages as { content: Part[] }[])[0]!.content;
    const tail = content.slice(-6).map((p) => (p.type === "text" ? p.text : `img ${p.image_url!.url.slice(-4)}`));
    expect(tail).toEqual([
      "Photo 1 of 3, t-4s, captured_at_ms=10000, HISTORY: earlier actions", "img /9gA",
      "Photo 2 of 3, t-2s, captured_at_ms=12000, HISTORY: earlier actions", "img /9gB",
      "Photo 3 of 3, t-0s, captured_at_ms=14000, CURRENT: visible facts now", "img /9gC",
    ]);
    const texts = content.filter((p) => p.type === "text").map((p) => p.text!);
    expect(texts).toContain("Memory: A cup was put in the kitchen sink.");
    expect(texts).toContain(`Detections: [{"id":"d1","class":"person","box":[10,20,100,200]},{"id":"d2","class":"cup","box":[120,160,30,30]}]`);
  });

  it("잘라 키운 사진은 앞에 CLOSER_NOTE 한 줄을 두고 같은 꼴로 묻는다", async () => {
    fake = await startFakeOpenAI({ reply: () => graphText([{ subject: "d1", relation: "empty", object: "none", place: "unknown" }]) });
    const vlm = new VlmClient({ baseUrl: `${fake.url}/v1`, model: "m", apiKey: "", extraBody: {} });
    const crop = [{ id: "d1", class: "cup", box: [220.4, 160, 40, 20] as [number, number, number, number], score: 0.7 }];
    const r = await askSceneGraph(vlm, [frameAt("e3.c1", 5000, Buffer.from([0xff, 0xd8, 0]))], crop, undefined, CLOSER_NOTE);
    expect(r.graph?.relations).toEqual([{ subject: "d1", relation: "empty", object: "none", place: "unknown" }]);
    const texts = ((fake.requests.at(-1)!.body.messages as { content: Part[] }[])[0]!.content).filter((p) => p.type === "text").map((p) => p.text!);
    const at = texts.indexOf(CLOSER_NOTE);
    expect(at).toBeGreaterThan(0);
    expect(texts[at + 1]).toBe(`Detections: [{"id":"d1","class":"cup","box":[220,160,40,20]}]`);
  });

  it("장면 VLM은 openai 기본 gpt-5.5에 생각 끔(reasoning_effort none)이다", () => {
    const { endpoints, vlm } = createInference({ INFERENCE_MODE: "openai" });
    expect(vlm.model).toBe("gpt-5.5");
    expect(endpoints.vlm.extraBody).toEqual({ reasoning_effort: "none" });
  });
});

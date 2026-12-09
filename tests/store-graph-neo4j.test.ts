// 실제 Neo4j 연결 시험: NEO4J_URL이 있을 때만 돈다(docker compose -f deploy/compose.dev.yaml up -d neo4j, NEO4J_PASSWORD=noonchi-dev).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { graphConfig, Neo4jGraph } from "../src/store/graph.js";

const on = !!process.env.NEO4J_URL;

describe.skipIf(!on)("Neo4jGraph(실제 Neo4j)", () => {
  let g: Neo4jGraph;
  const scope = `test-${randomUUID()}`;
  beforeAll(async () => { g = await Neo4jGraph.connect(graphConfig(process.env)); });
  afterAll(async () => { await g?.clear(scope); await g?.close(); });

  it("저장 · 덮어쓰기 · 지우기 · 불러오기 왕복, 수는 정수 그대로", async () => {
    await g.save(scope, [{ label: "Event", key: "1", props: { at_ms: 1_700_000_000_123, text: "x", data: { a: [1, 2] } } }, { label: "Event", key: "2", props: { text: "y" } }]);
    await g.save(scope, [{ label: "Event", key: "2", props: null }]);
    expect(await g.load(scope, "Event")).toEqual([{ key: "1", props: { at_ms: 1_700_000_000_123, text: "x", data: { a: [1, 2] } } }]);
  });

  it("한 저장 안에서 실패하면 아무것도 남지 않는다", async () => {
    await expect(g.save(scope, [{ label: "Memory", key: "a", props: { v: 1 } }, { label: "bad label", key: "b", props: {} }])).rejects.toThrow();
    expect(await g.load(scope, "Memory")).toEqual([]);
  });

  it("ping", async () => { expect(await g.ping()).toBe(true); });
});

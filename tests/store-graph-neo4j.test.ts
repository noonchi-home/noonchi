// 실제 Neo4j 연결 시험: NEO4J_URL이 있을 때만 돈다(docker compose -f deploy/compose.dev.yaml up -d neo4j, NEO4J_PASSWORD=noonchi-dev).
import { randomUUID } from "node:crypto";
import neo4j, { type Driver } from "neo4j-driver";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { graphConfig, Neo4jGraph } from "../src/store/graph.js";

const on = !!process.env.NEO4J_URL;

describe.skipIf(!on)("Neo4jGraph(실제 Neo4j)", () => {
  let g: Neo4jGraph;
  let driver: Driver;
  const config = graphConfig(process.env);
  const scope = `test-${randomUUID()}`;
  beforeAll(async () => {
    g = await Neo4jGraph.connect(config);
    driver = neo4j.driver(config.url, neo4j.auth.basic(config.user, config.password));
  }, 30_000);
  afterAll(async () => {
    try { await g?.clear(scope); }
    finally { await Promise.all([g?.close(), driver?.close()]); }
  }, 30_000);

  it("저장 · 덮어쓰기 · 지우기 · 불러오기 왕복, 수는 정수 그대로", async () => {
    const event = { at_ms: 1_700_000_000_123, text: "x", data: { a: [1, 2] }, day: "2026-12-09" };
    await g.save(scope, [{ label: "Event", key: "1", props: event }, { label: "Event", key: "2", props: { text: "y" } }]);
    const moved = { ...event, day: "2026-12-10" };
    await g.save(scope, [{ label: "Event", key: "1", props: moved }]);
    await g.save(scope, [{ label: "Event", key: "2", props: null }]);
    expect(await g.load(scope, "Event")).toEqual([{ key: "1", props: moved }]);
    const days = await driver.executeQuery("MATCH (:Event {scope: $scope})-[:ON_DAY]->(d:Day) RETURN d.day AS day", { scope }, { database: config.database });
    expect(days.records.map((row) => row.get("day"))).toEqual([moved.day]);
  }, 30_000);

  it("한 저장 안에서 실패하면 아무것도 남지 않는다", async () => {
    const query = (cypher: string) => driver.executeQuery(cypher, {}, { database: config.database });
    await query("CREATE CONSTRAINT atomic_probe_token IF NOT EXISTS FOR (n:AtomicProbe) REQUIRE (n.scope, n.token) IS UNIQUE");
    try {
      await g.save(scope, [{ label: "AtomicProbe", key: "a", props: { token: "taken" } }]);
      await expect(g.save(scope, [
        { label: "Memory", key: "a", props: { v: 1 } }, { label: "AtomicProbe", key: "b", props: { token: "taken" } },
      ])).rejects.toThrow();
      expect(await g.load(scope, "Memory")).toEqual([]);
      await expect(g.save(scope, [
        { label: "AtomicProbe", key: "c", props: { token: "same" } }, { label: "AtomicProbe", key: "d", props: { token: "same" } },
      ], { replace: true })).rejects.toThrow();
      expect(await g.load(scope, "AtomicProbe")).toEqual([{ key: "a", props: { token: "taken" } }]);
    } finally { await query("DROP CONSTRAINT atomic_probe_token IF EXISTS"); }
  }, 30_000);

  it("ping", async () => { expect(await g.ping()).toBe(true); });
});

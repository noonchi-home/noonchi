// 그래프 저장소: 설정 읽기와 시험용 가짜 저장소(MemoryGraph)가 Neo4j처럼 트랜잭션 하나로 저장 · 실패 때 아무것도 남기지 않는다.
import { describe, expect, it } from "vitest";
import { graphConfig, MemoryGraph } from "../src/store/graph.js";

describe("graphConfig", () => {
  it("값이 없으면 vitest 안에서는 프로세스 안 저장소(memory:)", () => {
    expect(graphConfig({})).toEqual({ url: "memory:", user: "neo4j", password: "", database: "neo4j" });
  });

  it("NEO4J_* 값을 쓰고, bolt · neo4j 주소가 아니면 시작을 막는다", () => {
    expect(graphConfig({ NEO4J_URL: "neo4j://db:7687", NEO4J_USER: "u", NEO4J_PASSWORD: "p", NEO4J_DATABASE: "d" }))
      .toEqual({ url: "neo4j://db:7687", user: "u", password: "p", database: "d" });
    expect(() => graphConfig({ NEO4J_URL: "http://db:7474" })).toThrow(/NEO4J_URL/);
  });
});

describe("MemoryGraph", () => {
  it("scope · 라벨마다 줄을 저장하고 같은 열쇠는 덮어쓰며 null은 지운다", async () => {
    const g = new MemoryGraph();
    await g.save("a", [{ label: "Event", key: "1", props: { text: "x" } }, { label: "Event", key: "2", props: { text: "y" } }]);
    await g.save("a", [{ label: "Event", key: "1", props: { text: "z" } }, { label: "Event", key: "2", props: null }]);
    await g.save("b", [{ label: "Event", key: "1", props: { text: "other" } }]);
    expect(await g.load("a", "Event")).toEqual([{ key: "1", props: { text: "z" } }]);
    expect(await g.load("b", "Event")).toEqual([{ key: "1", props: { text: "other" } }]);
  });

  it("fail() 뒤 저장은 던지고 아무것도 남기지 않는다", async () => {
    const g = new MemoryGraph();
    g.fail();
    await expect(g.save("a", [{ label: "Event", key: "1", props: { text: "x" } }])).rejects.toThrow();
    expect(await g.load("a", "Event")).toEqual([]);
    await g.save("a", [{ label: "Event", key: "1", props: { text: "x" } }]);
    expect(await g.load("a", "Event")).toHaveLength(1);
  });

  it("gate()가 열릴 때까지 저장이 끝나지 않는다", async () => {
    const g = new MemoryGraph();
    const gate = g.gate();
    let done = false;
    const saving = g.save("a", [{ label: "Event", key: "1", props: {} }]).then(() => { done = true; });
    await new Promise(r => setTimeout(r, 20));
    expect(done).toBe(false);
    gate.open();
    await saving;
    expect(done).toBe(true);
  });

  it("clear(scope)는 그 scope만 지운다", async () => {
    const g = new MemoryGraph();
    await g.save("a", [{ label: "Event", key: "1", props: {} }]);
    await g.save("b", [{ label: "Event", key: "1", props: {} }]);
    await g.clear("a");
    expect(await g.load("a", "Event")).toEqual([]);
    expect(await g.load("b", "Event")).toHaveLength(1);
  });
});

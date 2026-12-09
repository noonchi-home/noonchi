// 표 ↔ 그래프: 저장한 바뀜을 새 표로 불러오면 같은 줄, 커밋마다 차례대로 저장(write-behind), 실패는 flush가 알린다.
import { describe, expect, it } from "vitest";
import { MemoryGraph } from "../src/store/graph.js";
import { loadTables, Persister } from "../src/store/persist.js";
import { Tables } from "../src/store/tables.js";

const SPECS = [{ table: "events", label: "Event" }, { table: "meta", label: "Meta" }] as const;
const make = () => new Tables(SPECS.map((s) => s.table));

describe("Persister · loadTables", () => {
  it("save한 바뀜을 다른 scope와 섞지 않고 새 표로 불러온다(지운 줄 빼고, JSON 열 그대로)", async () => {
    const g = new MemoryGraph();
    const p = new Persister(g, "s1", SPECS);
    await p.save([
      { table: "events", key: "1", row: { id: 1, data: { a: [1, { b: null }] } } },
      { table: "events", key: "2", row: { id: 2 } },
      { table: "meta", key: "k", row: { value: "v" } },
    ]);
    await p.save([{ table: "events", key: "2", row: null }]);
    await new Persister(g, "s2", SPECS).save([{ table: "events", key: "9", row: { id: 9 } }]);
    const t = make();
    await loadTables(g, "s1", SPECS, t);
    expect([...t.entries("events")]).toEqual([["1", { id: 1, data: { a: [1, { b: null }] } }]]);
    expect(t.get("meta", "k")).toEqual({ value: "v" });
  });

  it("attach: 커밋마다 차례대로 저장하고 flush가 기다린다", async () => {
    const g = new MemoryGraph();
    const t = make();
    const p = new Persister(g, "s", SPECS);
    p.attach(t);
    const gate = g.gate();
    t.tx(() => t.put("events", "1", { id: 1 }));
    t.tx(() => t.put("events", "1", { id: 1, text: "b" }));
    let done = false;
    const f = p.flush().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false);
    gate.open();
    await f;
    expect(await g.load("s", "Event")).toEqual([{ key: "1", props: { id: 1, text: "b" } }]);
  });

  it("attach: 저장이 실패하면 healthy가 false, flush가 던지고, 다음 커밋은 다시 보낸다", async () => {
    const g = new MemoryGraph();
    const t = make();
    const p = new Persister(g, "s", SPECS);
    const logs: string[] = [];
    p.attach(t, (l) => logs.push(l));
    g.fail();
    t.tx(() => t.put("events", "1", { id: 1 }));
    await expect(p.flush()).rejects.toThrow();
    expect(p.healthy()).toBe(false);
    expect(logs.join()).toMatch(/Neo4j/);
    t.tx(() => t.put("events", "2", { id: 2 }));
    await p.flush();
    expect(p.healthy()).toBe(true);
    // 실패한 바뀜(1번 줄)도 다음 저장에 함께 다시 보낸다
    expect((await g.load("s", "Event")).map((n) => n.key).sort()).toEqual(["1", "2"]);
  });

  it("빈 바뀜은 저장하지 않는다", async () => {
    const g = new MemoryGraph();
    await new Persister(g, "s", SPECS).save([]);
    expect(g.saves).toBe(0);
  });
});

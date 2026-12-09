// 서버와 Neo4j: 연속 3번 저장에 실패하면 /api/health db가 false이고 그 뒤 집을 바꿔도 집이 열린다,
// srv.settle()이 남은 기록 쓰기를 기다린다, srv.close()가 남은 쓰기를 커밋한다.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeOpenAI, type FakeServer } from "../scripts/fake-openai.js";
import { HistoryDb } from "../src/brain/history/db.js";
import type { HealthView } from "../src/contract/events.js";
import type { PlanView } from "../src/contract/plan.js";
import { fetchRetry } from "../src/shared/net.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { MemoryGraph } from "../src/store/graph.js";
import { runtimeScope } from "../src/store/scope.js";
import { ScriptedDetector } from "./helpers/detectors.js";
import { startFakeFsmLlm, fsmLlmEnv, type FakeFsmLlm } from "./helpers/fake-llm.js";

let srv: RunningServer | undefined;
let fake: FakeServer | undefined;
let fakeLlm: FakeFsmLlm | undefined;
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await fake?.close();
  fake = undefined;
  await fakeLlm?.close();
  fakeLlm = undefined;
});

const docPlan = (): PlanView => {
  const md = readFileSync(new URL("../docs/plan-contract.md", import.meta.url), "utf8");
  return JSON.parse(/```json\r?\n([\s\S]*?)```/.exec(md)![1]!).plan as PlanView;
};

describe("서버와 Neo4j 기록 쓰기", () => {
  it("Neo4j 저장이 연속 3번 실패하면 /api/health db가 false이고, 그 뒤 다른 집으로 바꿔도 집이 열린다", async () => {
    fake = await startFakeOpenAI();
    fakeLlm = await startFakeFsmLlm();
    const graph = new MemoryGraph();
    srv = await startServer({
      env: { HUB: "memory", PORT: "0", RUNTIME_DIR: mkdtempSync(join(tmpdir(), "rt-")), REFLECT_AT: "off", PHONE_PORT: "0", PHONE_HOST: "127.0.0.1", BRAIN: "1",
        VLM_BASE_URL: `${fake.url}/v1`, ...fsmLlmEnv(fakeLlm), OPENAI_API_KEY: "fake-key", OPENAI_BASE_URL: `${fake.url}/v1` },
      brain: { detector: new ScriptedDetector(() => []) }, log: () => {}, graph,
    });
    expect(await srv.settle(5000)).toBe(true);
    expect(srv.historyWriter.writable()).toBe(true);
    graph.fail(3);
    for (let k = 0; k < 3; k++) {
      await expect(srv.historyWriter.add("execution", k, "실패")).rejects.toThrow(/Neo4j/);
    }
    expect(srv.historyWriter.writable()).toBe(false);
    const health = (await (await fetchRetry(`${srv.url}/api/health`)).json()) as HealthView;
    expect(health.ready.db).toBe(false);
    const from = srv.twin.home.id;
    const to = from === "oneroom" ? "apartment" : "oneroom";
    await srv.switchHome(to);
    expect(srv.twin.home.id).toBe(to);
  }, 60_000);

  it("srv.settle()이 남은 기록 쓰기가 커밋될 때까지 기다린다", async () => {
    const runtime = mkdtempSync(join(tmpdir(), "rt-"));
    const graph = new MemoryGraph();
    srv = await startServer({ env: { HUB: "memory", PORT: "0", HOME_ID: "oneroom", RUNTIME_DIR: runtime, REFLECT_AT: "off" }, graph, log: () => {} });
    expect(await srv.settle(5000)).toBe(true);
    const gate = graph.gate();
    try {
      const r = await fetchRetry(`${srv.url}/api/plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan: docPlan() }) });
      expect(r.status).toBe(200);
      expect(await srv.settle(100)).toBe(false);
      expect(srv.history.list({ kinds: ["plan"] })).toEqual([]);
    } finally {
      gate.open();
    }
    expect(await srv.settle(5000)).toBe(true);
    expect(srv.history.list({ kinds: ["plan"] }).map((row) => row.subject)).toEqual(["cup-1"]);
  });

  it("srv.close()가 아직 커밋하지 않은 쓰기를 커밋하고 닫는다", async () => {
    const runtime = mkdtempSync(join(tmpdir(), "rt-"));
    const graph = new MemoryGraph();
    srv = await startServer({ env: { HUB: "memory", PORT: "0", HOME_ID: "oneroom", RUNTIME_DIR: runtime, REFLECT_AT: "off" }, graph, log: () => {} });
    const writes = Array.from({ length: 50 }, (_, i) => srv!.historyWriter.add("execution", i, `일 ${i}`, { subject: `c-${i}` }));
    await srv.close();
    srv = undefined;
    await expect(Promise.all(writes)).resolves.toHaveLength(50);
    const db = await HistoryDb.load(graph, runtimeScope(runtime));
    try {
      expect(db.list({ kinds: ["execution"] })).toHaveLength(50);
    } finally {
      db.close();
    }
  });
});

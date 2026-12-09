// 서버의 기록 노드에 RELIABLE 메시지 2,000건을 보내 배치 저장과 다시 불러오기를 확인한다.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryDb } from "../src/brain/history/db.js";
import { BusNode, MemoryBus } from "../src/bus/index.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { startFakeOpenAI, type FakeServer } from "../scripts/fake-openai.js";
import { MemoryGraph } from "../src/store/graph.js";
import { runtimeScope } from "../src/store/scope.js";
import { ScriptedDetector } from "./helpers/detectors.js";
import { startFakeFsmLlm, fsmLlmEnv, type FakeFsmLlm } from "./helpers/fake-llm.js";

const TOTAL = 2000;
const TOPICS = ["/act/log", "/robot/changes", "/goal/changes", "/brain/person_changes", "/manager/changes"] as const;
/** 기록 줄 시각: 서버가 스스로 남기는 줄과 섞이지 않게 먼 날로 둔다. */
const BASE_MS = Date.parse("2099-01-01T00:00:00Z");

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

describe("기록 DB 쓰기 부하", () => {
  it("RELIABLE 2,000건을 묶어 커밋하고 모두 다시 불러온다", async () => {
    const bus = new MemoryBus({ warn: () => {} });
    const graph = new MemoryGraph();
    let boot = "";
    const runtime = mkdtempSync(join(tmpdir(), "rt-load-"));
    fake = await startFakeOpenAI();
    fakeLlm = await startFakeFsmLlm();
    srv = await startServer({
      env: { HUB: "memory", PORT: "0", RUNTIME_DIR: runtime, REFLECT_AT: "off", PHONE_PORT: "0", PHONE_HOST: "127.0.0.1", BRAIN: "1",
        VLM_BASE_URL: `${fake.url}/v1`, ...fsmLlmEnv(fakeLlm), OPENAI_API_KEY: "fake-key", OPENAI_BASE_URL: `${fake.url}/v1` },
      brain: { detector: new ScriptedDetector(() => []) }, graph, log: () => {}, openBus: async (_env, o) => { boot = o.boot; return bus; },
    });
    expect(await srv.settle(5000)).toBe(true);
    // 첫 집의 세대는 <집 id>#1이다(src/server/start.ts epochOf)
    const epoch = { boot, home: `${srv.twin.home.id}#1` };
    const node = (name: "act" | "brain" | "manager" | "goal") => new BusNode({ name, bus, epoch, log: () => {} });
    const act = node("act"), brain = node("brain"), manager = node("manager"), goal = node("goal");
    const send = (i: number): Promise<void> => {
      const at = BASE_MS + i;
      switch (TOPICS[i % TOPICS.length]) {
        case "/act/log": return act.publish("/act/log", { type: "execution", at_ms: at, plan_id: `load-${i}`, state: "running", text: `부하 ${i}` });
        case "/robot/changes": return act.publish("/robot/changes", { state: "idle", since_ms: at, step: null });
        case "/goal/changes": return goal.publish("/goal/changes", { state: "idle", since_ms: at, id: null, action: null, left_ms: null, reason: null, result: null });
        case "/brain/person_changes": return brain.publish("/brain/person_changes", { type: "person", state: "load", name: "부하", source: "world", decision_id: null, since_ms: at });
        default: return manager.publish("/manager/changes", { owner: "idle", since_ms: at, tasks: [] });
      }
    };

    const sendsBefore = graph.saves;
    const { commits: commitsBefore } = await srv.historyWriter.stats();
    for (let i = 0; i < TOTAL; i += 20) {
      await Promise.all(Array.from({ length: Math.min(20, TOTAL - i) }, (_, k) => send(i + k)));
      await new Promise((r) => setImmediate(r));
    }
    expect(await srv.settle(30_000)).toBe(true);
    expect(TOPICS.map((topic) => bus.length(topic))).toEqual([0, 0, 0, 0, 0]);

    const { commits } = await srv.historyWriter.stats();
    const saves = graph.saves - sendsBefore;
    expect(commits - commitsBefore).toBe(saves);
    expect(saves).toBeGreaterThan(0);
    expect(saves).toBeLessThan(TOTAL);

    const query = { since: BASE_MS, limit: TOTAL * 2 };
    const written = srv.history.list(query);
    expect(written.map((row) => row.at_ms - BASE_MS)).toEqual(Array.from({ length: TOTAL }, (_, i) => i));
    await srv.close();
    srv = undefined;
    const reloaded = await HistoryDb.load(graph, runtimeScope(runtime));
    expect(reloaded.list(query)).toEqual(written);
  }, 180_000);
});

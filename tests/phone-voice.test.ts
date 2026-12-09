// 실제 폰 말: 명령·질문이 떠 있으면 폰의 말(say)을 먼저 답으로 맞춰 보고(「완료」「다 했어」, 질문 답, 「그만」), 맞으면 에이전트로 보내지 않는다.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import { startFakeOpenAI, type FakeServer } from "../scripts/fake-openai.js";
import { matchChoice } from "../src/act/tasks.js";
import { ASK_PROMPT, STEP_DONE, STOP } from "../src/act/prompts.js";
import { createPhoneServer, type PhoneServer } from "../src/phone/server.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { ScriptedDetector } from "./helpers/detectors.js";
import { startFakeLlm, type FakeLlm } from "./helpers/llm.js";
import { startFakeFsmLlm, type FakeFsmLlm, fsmLlmEnv } from "./helpers/fake-llm.js";
import { BOX_START, BOX_WALLS } from "./helpers/align.js";
import { openPhone } from "./helpers/ws.js";
import { useLearnedMemory } from "./helpers/memory.js";
import { CUP_FSM_MEMORY, type FsmMemory } from "../src/brain/decision.js";

/** 폰 말 답을 보는 시험의 기억: seed에 자리에 없음에서 묻기·에어컨 켜기 화살표를 더한다(화살표는 직전 상태에서만 나가고, 이 시험 장면에는 사람이 없다). */
const AWAY_ASKS: FsmMemory = { ...CUP_FSM_MEMORY, states: CUP_FSM_MEMORY.states.map((s) => (s.id !== "away" ? s : { ...s, next: [...s.next,
  { to: "away", on: "식탁에 컵이 남아 있다.", action: "사용자에게 물어보기" }, { to: "away", on: "집이 덥다.", action: "에어컨 켜기" }] })) };
/** 그 기억을 오늘 판본으로 넣은 runtime 폴더. */
const runtimeWithAsks = async () => { const dir = mkdtempSync(join(tmpdir(), "rt-")); await useLearnedMemory(dir, AWAY_ASKS); return dir; };


type Msg = Record<string, any>;
const SYNC = { landmarks: [], walls: BOX_WALLS, start: BOX_START };
let phone: PhoneServer | undefined;
let ws: WebSocket | undefined;
afterEach(async () => {
  ws?.close();
  ws = undefined;
  await phone?.close();
  phone = undefined;
});

async function until(list: Msg[], n: number, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; list.length < n; ) {
    if (Date.now() > end) throw new Error("답이 오지 않았습니다");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("폰 음성 질문", () => {
  it("명령이 떠 있으면 말을 답으로 받고 에이전트로 보내지 않는다. 맞지 않는 말은 에이전트로 간다", async () => {
    const said: string[] = [];
    const answered: string[] = [];
    phone = createPhoneServer({
      sync: SYNC, onEye: () => {}, log: () => {},
      onSay: async (t) => { said.push(t); return { reply: "에이전트" }; },
      onAnswer: (t) => { answered.push(t); return t.includes("완료") ? { handled: true, reply: "" } : { handled: false }; },
    });
    const { port } = await phone.listen(0, "127.0.0.1");
    const replies: Msg[] = [];
    ws = await openPhone(`ws://127.0.0.1:${port}/phone/events`, { setup: (s) => s.on("message", (d) => {
      const m = JSON.parse(String(d)) as Msg;
      if (m.type === "reply") replies.push(m);
    }) });
    ws.send(JSON.stringify({ type: "say", text: "  완료 " }));
    await until(replies, 1);
    ws.send(JSON.stringify({ type: "say", text: "불 꺼 줘" }));
    await until(replies, 2);
    expect(replies.map((m) => m.text)).toEqual(["", "에이전트"]);
    expect(replies[0]).not.toHaveProperty("pending");
    expect(replies[1]).not.toHaveProperty("pending");
    expect(answered).toEqual(["완료", "불 꺼 줘"]);
    expect(said).toEqual(["불 꺼 줘"]);
  });
});

describe("말과 선택지 맞추기", () => {
  const step = [STEP_DONE];
  const ask = ASK_PROMPT.choices;
  it("버튼 글이나 그 선택지의 말이 들어 있으면 그 선택지", () => {
    expect(matchChoice("완료", step)?.id).toBe("done");
    expect(matchChoice("응 다 했어", step)?.id).toBe("done");
    expect(matchChoice("이제 그만", [STOP])?.id).toBe("stop");
    expect(matchChoice("이따가 나중에 할게", step)).toBeNull();
    expect(matchChoice("치워 줘", ask)?.id).toBe("clear");
    expect(matchChoice("그냥 그대로 둬", ask)?.id).toBe("keep");
  });
  it("「완료」「다 했어」「그만」은 짧은 말 전체일 때만 맞춘다(늘 듣기의 주변 말에 걸리지 않게)", () => {
    for (const said of ["다 했어요", "응, 완료", "그만해요", "그만둬", "이제 그만!"]) expect(matchChoice(said, [STEP_DONE, STOP]), said).not.toBeNull();
    for (const said of ["그만큼 좋아", "그만이야", "숙제 다 했어?", "완료 버튼 어디 있어", "다 했어 그럼 밥 먹자"]) expect(matchChoice(said, [STEP_DONE, STOP]), said).toBeNull();
  });
  it("맞는 선택지가 없거나 빈 말이면 null", () => {
    expect(matchChoice("불 꺼 줘", step)).toBeNull();
    expect(matchChoice("  ", ask)).toBeNull();
  });
});

describe("startServer(BRAIN=1): 명령의 답이 아닌 들은 말(TV 소리 등)", () => {
  let srv: RunningServer | undefined;
  let fake: FakeServer | undefined;
  let fakeLlm: FakeFsmLlm | undefined;
  let llm: FakeLlm | undefined;
  afterEach(async () => {
    await srv?.close();
    srv = undefined;
    await fake?.close();
    fake = undefined;
    await fakeLlm?.close();
    fakeLlm = undefined;
    await llm?.close();
    llm = undefined;
  });
  const start = async (voice: boolean) => {
    fake = await startFakeOpenAI();
    llm = await startFakeLlm({ "TV 소리 좀 줄여 봐": ["알겠어요"] });
    fakeLlm = await startFakeFsmLlm();
    srv = await startServer({
      env: { HUB: "memory", PORT: "0", SCENARIO_EDGES: "0", RUNTIME_DIR: await runtimeWithAsks(), PHONE_PORT: "0", PHONE_HOST: "127.0.0.1", BRAIN: "1",
        VLM_BASE_URL: `${fake.url}/v1`, ...fsmLlmEnv(fakeLlm), ...llm.env, ...(voice ? { VOICE_REQUESTS: "1" } : {}) },
      brain: { detector: new ScriptedDetector(() => []) }, log: () => {},
    });
    const phoneUrl = new URL(srv.phoneUrls[0]!);
    const box: Msg[] = [];
    ws = await openPhone(`ws://${phoneUrl.host}/phone/events`, { options: { origin: phoneUrl.origin }, setup: (s) => s.on("message", (d, bin) => { if (!bin) box.push(JSON.parse(String(d)) as Msg); }) });
    ws.send(JSON.stringify({ type: "say", text: "TV 소리 좀 줄여 봐", at: { kind: "none" } }));
    for (const end = Date.now() + 5000; !box.some((m) => m.type === "reply") && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
    return box.filter((m) => m.type === "reply");
  };
  const heardRows = () => srv!.history.list({ kinds: ["world"] }).filter((r) => r.text === "들은 말 있음");

  it("기본(VOICE_REQUESTS 없음)은 버린다: 빈 답이고 대화 LLM·판단 입력(들은 말)으로 가지 않는다", async () => {
    const replies = await start(false);
    expect(replies).toEqual([{ type: "reply", text: "" }]);
    expect(llm!.bodies()).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 500));
    expect(heardRows()).toEqual([]);
  }, 30_000);

  it("VOICE_REQUESTS=1이면 지금처럼 들은 말로 남기고 대화 LLM이 답한다", async () => {
    const replies = await start(true);
    expect(replies[0]).toMatchObject({ text: "알겠어요" });
    await vi.waitFor(() => expect(heardRows().length).toBeGreaterThan(0), { timeout: 5000 });
  }, 30_000);
});


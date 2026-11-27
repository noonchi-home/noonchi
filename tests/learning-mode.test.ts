// tests/learning-mode.test.ts
// 관찰 학습: 판단·기록은 그대로, 행동만 비운다(FSM 판단의 행동, 미리 세운 목표, TV 규칙, 습관 방문, 말 요청 가전 도구, 계획 밖 가까이 보기).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type WebSocket from "ws";
import { startServer, type RunningServer } from "../src/server/start.js";
import { fetchRetry } from "../src/shared/net.js";
import { openWebSocket } from "./helpers/ws.js";
import { Learning, learningBody } from "../src/server/learning.js";
import { Decider } from "../src/brain/decide.js";
import { Trigger } from "../src/world/trigger.js";
import { LEARNED_FSM_MEMORY } from "../scripts/learned-memory.js";
import { tasksFor } from "../src/act/tasks.js";
import { pamClientFor, startFakePamLlm } from "./helpers/pam.js";
import { TvWatch } from "../src/goal/tv-watch.js";
import type { GoalIntent } from "../src/contract/machines.js";
import type { DecisionRecord } from "../src/contract/events.js";
import type { WorldView } from "../src/contract/world.js";

const NOONCHI = tasksFor("noonchi");
let srv: RunningServer | undefined;
const sockets: WebSocket[] = [];
afterEach(async () => { for (const w of sockets.splice(0)) w.terminate(); await srv?.close(); srv = undefined; });
const awayView = (at: number): WorldView => ({
  at_ms: at, objects: [], fixtures: [], devices: [], eye: null, frame_ms: at, vlm_missing: 0, yolo_missing: 0,
  person: { visible: false, since_ms: at - 1000, last_seen_ms: at - 1000, count: 0, room: null, room_label: null, position: null, position_ms: null, near: [], holding: [], facts: {}, answered_ms: null },
} as unknown as WorldView);

describe("관찰 학습", () => {
  it("켬/끔은 바뀔 때만 알리고, API 몸은 on 참·거짓만 받는다", () => {
    const l = new Learning();
    const seen: boolean[] = [];
    l.subscribe((on) => seen.push(on));
    expect(l.set(true)).toBe(true);
    expect(l.set(true)).toBe(false);
    expect(l.set(false)).toBe(true);
    expect(seen).toEqual([true, false]);
    expect(learningBody({ on: true })).toBe(true);
    for (const bad of [{}, { on: "true" }, null, { on: 1 }]) expect(() => learningBody(bad)).toThrow("on은 true나 false여야 해요.");
  });

  it("FSM 판단은 부르고 상태·화살표는 남기되 행동은 비운다", async () => {
    const pam = await startFakePamLlm({ predict: (v) => (v.last_state === "drinking" ? { observation: "o", reasoning: "r", state: "away", from: "drinking", next_index: 0 }
      : { observation: "o", reasoning: "r", state: "drinking", from: null, next_index: -1 }) });
    try {
      let on = true;
      const got: DecisionRecord[] = [];
      const clock = { t: 10_000, now() { return this.t; } };
      const d = new Decider({
        pam: pamClientFor(pam), world: { view: () => awayView(clock.t) }, trigger: new Trigger({ mode: "periodic", minGapMs: 0, periodMs: 1000, idleStopMs: 1_800_000, liveMs: 10_000, maxInflight: 1 }, 0),
        tasks: () => NOONCHI, memory: () => ({ memory: LEARNED_FSM_MEMORY, kind: "fsm", version: 1 }), emit: () => {}, offsetMinutes: 540, clock,
        onDecision: (r) => got.push(r), learning: () => on,
      });
      // 마시는 중 → (떠남 화살표) 자리에 없음을 두 번: 관찰 학습 중이면 행동 없음, 끝나면 컵 치우기
      const step = async () => { d.onFrame(); clock.t += 1000; d.tick(); await d.idle(); };
      await step();
      await step();
      expect(got.at(-1)).toMatchObject({ status: "valid", action: null, fsm: { state: "away", from: "drinking", action: "컵 치우기" } });
      on = false;
      await step();
      await step();
      expect(got.at(-1)).toMatchObject({ action: "컵 치우기" });
      d.stop();
    } finally {
      await pam.close();
    }
  });

  it("관찰 학습 중에는 TV 규칙이 끄기를 내지 않지만 시청 자리를 보는 동안은 지켜보고(VLM 1초 간격), 끝나면 끄기를 낸다", () => {
    let held = true;
    const sent: GoalIntent[] = [];
    const w = new TvWatch((i) => sent.push(i), { held: () => held });
    w.observe("tv", { power: "on", generation: 1, command_id: null });
    const e = { empty: true, watch: false, photo: 5000, seen: true, by: "yolo" as const, since: null };
    w.tick("tv", e, 7, 5100);
    expect(sent).toEqual([]);
    expect(w.watching()).toBe(true);
    held = false;
    w.tick("tv", e, 7, 5350);
    expect(sent.map((i) => i.op)).toEqual(["offer"]);
  });

  it("POST /api/learning으로 켜고 끄면 health·대시보드 접속 인사·기록 줄에 남고, 틀린 몸은 400이다", async () => {
    srv = await startServer({ env: { HUB: "memory", PORT: "0", HOME_ID: "oneroom", RUNTIME_DIR: mkdtempSync(join(tmpdir(), "learning-")) }, log: () => {} });
    const post = async (body: unknown) => { const r = await fetchRetry(srv!.url + "/api/learning", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() as Record<string, unknown> }; };
    const health = async () => (await (await fetchRetry(srv!.url + "/api/health")).json() as { learning?: boolean }).learning;
    expect(await health()).toBe(false);
    expect(await post({ on: "yes" })).toEqual({ status: 400, json: { ok: false, error: "on은 true나 false여야 해요." } });
    expect(await post({ on: true })).toEqual({ status: 200, json: { ok: true, learning: true } });
    expect(await health()).toBe(true);
    const seen: Record<string, unknown>[] = [];
    sockets.push(await openWebSocket(srv.url.replace(/^http/, "ws") + "/events", { setup: (w) => w.on("message", (d, bin) => { if (!bin) seen.push(JSON.parse(String(d))); }) }));
    await expect.poll(() => seen.find((m) => m.type === "learning")).toEqual({ type: "learning", on: true });
    expect((await post({ on: false })).json).toEqual({ ok: true, learning: false });
    await expect.poll(() => seen.filter((m) => m.type === "learning").at(-1)).toEqual({ type: "learning", on: false });
    await expect.poll(() => srv!.history.list({ kinds: ["mode"], limit: 10 }).map((r) => r.text)).toEqual(["관찰 학습 시작", "관찰 학습 끝"]);
  });
});

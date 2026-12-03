// 시스템 날짜 상태(GET /api/day, 접속 때 day 메시지)와 그 알림, 목표 노드 감시 잇기, 대시보드로 나가는 반성 사건(publicReflection).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REFLECT_TEXT } from "../src/brain/history/labels.js";
import { publicReflection } from "../src/brain/history/reflection-wire.js";
import { dayBroadcast, DAY_CHECK_MS } from "../src/server/finish-day.js";
import { VirtualClock } from "../src/bus/index.js";
import { keepGoalWatchers } from "../src/server/home/observe.js";
import { fetchRetry } from "../src/shared/net.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { fsmLlmEnv, startFakeFsmLlm, type FakeFsmLlm } from "./helpers/fake-llm.js";
import { openWebSocket } from "./helpers/ws.js";

let srv: RunningServer | undefined;
let llm: FakeFsmLlm | undefined;
afterEach(async () => {
  await srv?.close(); srv = undefined;
  await llm?.close(); llm = undefined;
});
type Msg = Record<string, any>;
async function start(clock: VirtualClock) {
  llm = await startFakeFsmLlm();
  srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: mkdtempSync(join(tmpdir(), "rt-")), ...fsmLlmEnv(llm) }, log: () => {}, clock });
  return srv;
}
const call = async (path: string) => (await (await fetchRetry(`${srv!.url}${path}`)).json()) as Msg;
const until = async (ok: () => boolean) => { const end = Date.now() + 3000; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); };

describe("날짜 바뀜 알림", () => {
  it("보낸 오늘을 기억하고, 시스템 날짜가 바뀌었을 때만 다시 보낸다", () => {
    let today = "2026-11-27";
    const sent: string[] = [];
    const days = dayBroadcast({ view: () => ({ today, real_today: today, shift: 0, finish: true, closing: false }), send: (d) => sent.push(d.today) });
    days.check();
    expect(sent).toEqual([]);
    today = "2026-11-28";
    days.check();
    days.check();
    expect(sent).toEqual(["2026-11-28"]);
    days.send();
    expect(sent).toEqual(["2026-11-28", "2026-11-28"]);
  });
});

describe("목표 노드 감시를 집 묶음에 잇기", () => {
  it("거울·TV 규칙·사용자 찾기·습관 방문 감시를 집 묶음에 둔다", () => {
    const core = {} as Parameters<typeof keepGoalWatchers>[0];
    const goal = { mirror: {}, tv: {}, rooms: { isBusy: () => false }, habits: { waiting: () => false } } as never as Parameters<typeof keepGoalWatchers>[1];
    keepGoalWatchers(core, goal);
    expect(core).toEqual({ goalMirror: goal.mirror, tvWatch: goal.tv, roomWatch: goal.rooms, habitWatch: goal.habits });
  });
});

describe("시스템 날짜 API", { timeout: 20_000 }, () => {
  it("켜 둔 채 달력 자정이 지나면 1분 안에 새 오늘로 day 메시지를 보낸다", async () => {
    const clock = new VirtualClock(Date.parse("2026-11-27T23:59:30+09:00"));
    const s = await start(clock);
    const box: Msg[] = [];
    const dash = await openWebSocket(`${s.url.replace(/^http/, "ws")}/events`, { setup: (ws) => ws.on("message", (d) => box.push(JSON.parse(String(d)))) });
    try {
      await until(() => box.some((m) => m.type === "day"));
      expect(box.filter((m) => m.type === "day").map((m) => m.day.today)).toEqual(["2026-11-27"]);
      await clock.advanceTo(clock.now() + DAY_CHECK_MS + 1000);
      await until(() => box.filter((m) => m.type === "day").length >= 2);
      expect(box.filter((m) => m.type === "day").map((m) => m.day.today)).toEqual(["2026-11-27", "2026-11-28"]);
      expect((await call("/api/day")).today).toBe("2026-11-28");
    } finally {
      dash.close();
    }
  });
});

describe("대시보드로 나가는 반성 사건", () => {
  it("화살표 사건·조건, 뺀 후보 조건, 거절 까닭, 실패 까닭이 든 글과 예전 기록의 검사 숫자 칸을 뺀다. 상태·행동 id와 발생 판정은 남긴다", () => {
    const edge = { from: "drinking", to: "away", on: "모델 사건", when: "모델 조건", action: "컵 치우기" };
    // 예전 기록에 남은 검사 숫자 칸(n·k·비율·통과·검정)은 대시보드로 보내지 않는다(채택 검사 없음)
    const moment = { day: "2026-11-27", at: "08:00:00", verdict: "followed" as const, action_at: "08:00:40", via: "person" as const };
    const oldCheck = { base_rate: 0, p0: 0.01, p_value: 0.0001, state: "drinking", action: "컵 치우기", on: "모델 사건", when: "모델 조건", n: 2, k: 2, unknown: 0, rate: 1, passed: true, to: "away", moments: [moment] };
    const done = publicReflection({
      type: "reflection", at_ms: 1, day: "2026-11-27", ok: true, version: 3, applies_day: "2026-11-28", text: REFLECT_TEXT.done(3, "2026-11-28"),
      learned: [edge], active: [edge], rejected: null,
      dropped: [{ from: "away", to: "watching_tv", on: "모델 사건", action: "에어컨 켜기", kept: false, reason: "habit", conditions: ["모델 조건"] }],
      checks: [oldCheck],
    });
    expect(JSON.stringify(done)).not.toMatch(/모델|p_value|base_rate|p0|"n"|"k"|"rate"|"passed"|"unknown"/);
    expect(done).toMatchObject({ ok: true, version: 3, text: REFLECT_TEXT.done(3, "2026-11-28"), learned: [{ from: "drinking", to: "away", action: "컵 치우기" }] });
    expect(done.checks).toEqual([{ state: "drinking", action: "컵 치우기", to: "away", moments: [moment] }]);
    const rejected = publicReflection({ type: "reflection", at_ms: 1, day: "2026-11-27", ok: false, version: null, applies_day: null, text: REFLECT_TEXT.rejected("모델 까닭"), rejected: "모델 까닭" });
    expect(rejected.text).toBe(REFLECT_TEXT.notUsed);
    expect(JSON.stringify(rejected)).not.toMatch(/모델/);
    const failed = publicReflection({ type: "reflection", at_ms: 1, day: "2026-11-27", ok: false, version: null, applies_day: null, text: REFLECT_TEXT.failed("모델 오류 글") });
    expect(failed.text).toBe(REFLECT_TEXT.failedPlain);
    const empty = publicReflection({ type: "reflection", at_ms: 1, day: "2026-11-27", ok: false, version: null, applies_day: null, text: REFLECT_TEXT.failed(REFLECT_TEXT.empty) });
    expect(empty.text).toBe(REFLECT_TEXT.failed(REFLECT_TEXT.empty));
  });
});

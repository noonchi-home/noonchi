// 시연 영상 TV · 저녁 장면이 시스템에서 참인지 본다. 합성 기록(녹화 VLM 답을 프레임으로 가리킴)을 진짜 노드로 재생한다(tests/helpers/scenario1-replay.ts).
// 기대값은 계획 「장면별 시험 표」와 촬영 진행표(plans/2026-11-27-demo-video-runbook.md)의 화면 줄 그대로 적는다.
// 재생 「normal」: 식탁에서 마시고 떠남 → 소파에서 TV 시청 → 컵 정리 → 거실 대기 자리 → 소파를 떠남 → TV 끔(시나리오 3 한 저녁 · 시나리오 2 ③).
// 재생 「remote_off」(관찰 학습): 소파를 떠난 지 20초에 사용자가 등록 전원 단추로 TV를 끈다(시나리오 2 ①).
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ScenarioEvent } from "../scripts/scenario1-judge.js";
import type { FsmMemory } from "../src/brain/decision.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { runNight } from "../src/brain/history/night.js";
import { reflectionDetail } from "../src/brain/history/reflection-detail.js";
import type { TraceRow } from "../src/contract/trace.js";
import type { TvHabitEvent } from "../src/contract/tv-habit.js";
import { CANDIDATES_ASK_THEN_CLEAR, markLeaveAt, oneChunkPerLine, tmp } from "./helpers/night-fakes.js";
import { pamClientFor, startFakePamLlm } from "./helpers/pam.js";
import { replayScenario, replayTraceRows, type ReplayCapture, type ReplayView } from "./helpers/scenario1-replay.js";

const line = (r: TraceRow) => `${r.name} · ${r.input} → ${r.output}`;
type Replay = { trace: ScenarioEvent[]; rows: TraceRow[]; personStates: ReplayCapture["personStates"] };
async function run(learning: boolean): Promise<Replay> {
  let rows: TraceRow[] = [];
  const capture: ReplayCapture = { personStates: [], commands: [], cupEvents: [], keywords: [], history: [], trace: [] };
  const trace = await replayScenario("normal", undefined, undefined, undefined, { learning, rows: (r) => { rows = r; }, capture });
  return { trace, rows, personStates: capture.personStates };
}
const at = (r: Replay, kind: ScenarioEvent["kind"]) => r.trace.find((e) => e.kind === kind)?.at ?? Number.NaN;
const kinds = (r: Replay) => r.trace.map((e) => e.kind);

let live: Replay;
let remote: ReplayView;
beforeAll(async () => {
  live = await run(false);
  // 관찰 학습 TV ①: 폰은 거실 대기 자리에서 시작한다(촬영 진행표 날 E). 「normal」은 실제 모드 기록이라 관찰 학습으로 다시 돌리지 않는다(목표가 서지 않아 사진 간격이 다르다)
  remote = await replayTraceRows("remote_off", { learning: true, remotePress: "manual_off" });
}, 180_000);

describe("시나리오 2 ③ TV 규칙(실제 모드, 관찰 학습 끔)", () => {
  it("떠나면 한 활동에 다섯 줄이 이 차례로 뜬다: 사용자 퇴장 확인 → 시청 자리 비어 있음(잰 값) → TV 켜짐 확인 → 끄기 실행 → 가전 상태 변화", () => {
    const off = live.rows.find((r) => r.name === "끄기 실행")!;
    const act = live.rows.filter((r) => r.activity_id === off.activity_id);
    expect(act.map((r) => r.name)).toEqual(["사용자 퇴장 확인", "시청 자리 비어 있음", "TV 켜짐 확인", "끄기 실행", "가전 상태 변화"]);
    expect(line(act[0]!)).toBe("사용자 퇴장 확인 · TV 시청 구역 → 자리 떠남");
    expect(`${act[1]!.name} · ${act[1]!.input}`).toBe("시청 자리 비어 있음 · YOLO 프레임");
    const empty = Number(/^(\d+\.\d)초 이어 비어 있음$/.exec(act[1]!.output)?.[1]);
    expect(empty).toBeGreaterThanOrEqual(2.5);
    expect(act.slice(2).map(line)).toEqual(["TV 켜짐 확인 · TV 전원 → 화면 켜짐", "끄기 실행 · TV → 가전 응답 확인", "가전 상태 변화 · TV → 꺼짐"]);
  });

  it("실제 끄기 명령은 빈 자리 TV 규칙이 낸다(명령 id tv:), 사용자가 끈 것이 아니고, 떠난 뒤 5초 안에 꺼진다", () => {
    const off = live.trace.find((e) => e.kind === "tv_off")!;
    expect(off.command).toMatch(/^tv:\d+$/);
    expect(live.rows.find((r) => r.name === "끄기 실행")!.refs.request_id).toBe(off.command);
    expect(kinds(live)).not.toContain("manual_off");
    expect(at(live, "tv_off_ack") - at(live, "left")).toBeLessThan(5_000);
  });
});

describe("시나리오 2 ① 관찰 학습 · 사용자가 리모컨으로 끔", () => {
  it("떠난 뒤 사용자가 리모컨으로 끄면 「리모컨 누름 · TV → 단추 누름 확인」에 이어 「가전 상태 변화 · TV → 사용자가 끔」이 뜨고, TV 규칙 줄은 없다", () => {
    const press = remote.rows.find((r) => r.name === "리모컨 누름")!;
    expect(line(press)).toBe("리모컨 누름 · TV → 단추 누름 확인");
    const off = remote.rows.find((r) => r.name === "가전 상태 변화" && r.output === "사용자가 끔")!;
    expect(line(off)).toBe("가전 상태 변화 · TV → 사용자가 끔");
    expect(off.cause_id).toBe(press.id);
    expect(remote.rows.some((r) => r.name === "사용자 퇴장 확인" || r.name === "끄기 실행")).toBe(false);
    expect(remote.rows.find((r) => r.name === "시청 종료")).toMatchObject({ output: "자리 떠남" });
  });

  it("기록에는 사용자가 리모컨으로 끈 TV 전원 줄(바꾼 쪽 resident)과 시청 종료 사건 하나가 남는다", () => {
    const offs = remote.history.filter((h) => h.kind === "device" && (h.data as { attr?: string; to?: string } | null)?.attr === "power" && (h.data as { to?: string }).to === "off");
    expect(offs.map((h) => [h.text, (h.data as { by?: string }).by])).toEqual([["거실 TV 꺼짐 · 사용자가 끔", "resident"]]);
    const habits = remote.history.filter(h => h.kind === "household" && h.text === "TV 시청 관측");
    expect(habits).toHaveLength(1);
    expect(habits[0]!.data).toMatchObject({ event: "tv_habit", observation: { kind: "watch_end", device: habits[0]!.subject, atMs: habits[0]!.at_ms } });
  });

  it("두 번(TV ①×2) 기록한 날의 밤 반성은 TV 습관 검사 2 / 2 통과, 행동 없는 TV 보는 중 → 자리에 없음 화살표, 반성 화면 자료(후보 「TV 끄기」, 사람이 한 일 둘)를 낸다", async () => {
    const day = "2026-11-29";
    const db = HistoryDb.open(join(tmp(), "noonchi.db"));
    const first = remote.history[0]!.at_ms;
    for (const i of [0, 1]) {
      const shift = (ms: number) => Date.parse(`${day}T08:00:00+09:00`) + i * 3_600_000 + (ms - first);
      for (const h of remote.history) {
        let data = h.data;
        if (h.kind === "household" && h.text === "TV 시청 관측") {
          const row = h.data as { event: "tv_habit"; observation: TvHabitEvent };
          data = { ...row, observation: { ...row.observation, atMs: shift(row.observation.atMs), originId: row.observation.originId + ":" + i } };
        }
        db.add(h.kind, shift(h.at_ms), h.text, { subject: h.subject ?? undefined, data });
      }
    }
    const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
    try {
      const r = await runNight(db, pamClientFor(pam), day, { dir: tmp() });
      if (!r.ok) throw new Error(r.error);
      const watching = (db.memoryVersion(r.version)!.memory as FsmMemory).states.find((s) => s.id === "watching_tv")!;
      expect(watching.next.at(-1)).toEqual({ to: "away", on: "사용자가 TV 보기를 끝내고 자리를 뜬다." });
      expect(JSON.stringify(db.memoryVersion(r.version)!.memory)).not.toContain("TV 끄기");
      const d = reflectionDetail(db, day);
      expect(d.checks.find((c) => c.rule === "tv_off_after_watch")).toMatchObject({ state: "watching_tv", to: "away", action: "TV 끄기", today: true });
      expect(d.checks.find((c) => c.rule === "tv_off_after_watch")!.moments.map((m) => m.verdict)).toEqual(["followed", "followed"]);
      expect(d.candidates).toContainEqual({ state: "watching_tv", to: "away", action: "TV 끄기" });
      expect(d.did.filter((x) => x.action === "TV 끄기").map((x) => x.via)).toEqual(["person", "person"]);
    } finally {
      await pam.close();
    }
  }, 60_000);
});

describe("시나리오 2 ① 관찰 학습", () => {
  it("관찰 학습 중에는 TV 규칙이 끄지 않는다: 「사용자 퇴장 확인」 · 「끄기 실행」 줄과 끄기 명령이 없고, 「시청 종료 · <구역> → 자리 떠남」은 뜬다", () => {
    expect(remote.rows.some((r) => r.name === "사용자 퇴장 확인" || r.name === "끄기 실행")).toBe(false);
    expect(remote.at("tv_off")).toBeNaN();
    expect(remote.rows.find((r) => r.name === "시청 종료")).toMatchObject({ output: "자리 떠남" });
  });
});

describe("시나리오 3 한 저녁(실제 모드, 관찰 학습 끔)", () => {
  it("① 컵을 두고 일어나면 다음 활동을 확인하는 동안 컵은 그대로다: 확인 중 → TV 시청을 본 뒤에야 식탁으로 간다", () => {
    expect(at(live, "checking")).toBeLessThan(at(live, "watch"));
    for (const k of ["table_go", "pick"] as const) expect(at(live, k)).toBeGreaterThanOrEqual(at(live, "watch"));
  });

  it("② 다른 활동을 확인하면 목표 줄이 「다음 활동 관찰 중」 → 「사용자 활동 변화 · 식사 → TV 시청」 → 「다른 활동 확인」 차례이고, 그 뒤에 식탁으로 간다", () => {
    const goal = live.rows.filter((r) => r.refs.goal_id && (r.name === "목표 준비" || r.name === "사용자 활동 변화"));
    const said = goal.map((r) => `${r.name} → ${r.output}`);
    const at = (t: string) => said.indexOf(t);
    expect(at("목표 준비 → 다음 활동 관찰 중")).toBeGreaterThanOrEqual(0);
    expect(at("사용자 활동 변화 → TV 시청")).toBeGreaterThan(at("목표 준비 → 다음 활동 관찰 중"));
    expect(at("목표 준비 → 다른 활동 확인")).toBeGreaterThan(at("사용자 활동 변화 → TV 시청"));
    expect(live.rows.map(line)).toContain("행동 선택 · 다른 활동 시작 → 컵 정리 시작 · 배운 전이");
    expect(line(goal.find((r) => r.name === "사용자 활동 변화")!)).toBe("사용자 활동 변화 · 식사 → TV 시청");
    expect(goal.filter((r) => r.name === "목표 준비").every((r) => r.input.startsWith("컵 치우기"))).toBe(true);
  });

  it("③ TV를 보는 동안 컵을 치운다: 식탁 → 집기 → 싱크대 → 놓기가 한 활동이고, 치우는 동안 TV는 꺼지지 않는다", () => {
    const steps = live.rows.filter((r) => r.kind === "EXECUTION");
    expect(new Set(steps.map((r) => r.activity_id)).size).toBe(1);
    expect(steps.map((r) => r.name)).toEqual(["이동 안내", "집기 안내", "이동 안내", "배치 안내"]);
    expect(kinds(live).slice(kinds(live).indexOf("table_go"), kinds(live).indexOf("plan_done") + 1)).toEqual(["table_go", "pick", "sink_go", "place", "in_sink", "plan_done"]);
    expect(at(live, "tv_off")).toBeGreaterThan(at(live, "plan_done"));
  });

  it("③ 폰이 식탁 · 싱크대를 보는 동안에도 사람 상태는 「TV 보는 중」이다(사용자 자리가 화면 밖이면 상태를 이어 간다)", () => {
    const from = at(live, "table_go"), to = at(live, "place");
    expect(live.personStates.filter((s) => s.at <= from).at(-1)?.state).toBe("watching_tv");
    expect(live.personStates.filter((s) => s.at > from && s.at <= to)).toEqual([]);
  });

  it("④ 정리 뒤 거실 대기 자리로 가서 기다리고, 사용자가 소파를 떠난 뒤에 TV를 끈다", () => {
    const after = live.trace.filter((e) => e.at >= at(live, "plan_done"));
    expect(after.find((e) => e.kind === "return")?.id).toBe("living_standby");
    expect(after.map((e) => e.kind).filter((k) => ["return", "standby", "left", "tv_off"].includes(k))).toEqual(["return", "standby", "left", "tv_off"]);
  });
});

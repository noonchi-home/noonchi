// 시연 영상 TV · 저녁 장면이 시스템에서 참인지 본다. 합성 기록(녹화 VLM 답을 프레임으로 가리킴)을 진짜 노드로 재생한다(tests/helpers/scenario1-replay.ts).
// 기대값은 계획 「장면별 시험 표」와 촬영 진행표(plans/2026-11-27-demo-video-runbook.md)의 화면 줄 그대로 적는다.
// 재생 「normal」: 식탁에서 마시고 떠남 → 소파에서 TV 시청 → 컵 정리 → 거실 대기 자리 → 소파를 떠남 → TV 끔(시나리오 3 한 저녁 · 시나리오 2 ③).
import { beforeAll, describe, expect, it } from "vitest";
import type { ScenarioEvent } from "../scripts/scenario1-judge.js";
import type { TraceRow } from "../src/contract/trace.js";
import { replayScenario } from "./helpers/scenario1-replay.js";

const line = (r: TraceRow) => `${r.name} · ${r.input} → ${r.output}`;
type Replay = { trace: ScenarioEvent[]; rows: TraceRow[] };
async function run(learning: boolean): Promise<Replay> {
  let rows: TraceRow[] = [];
  const trace = await replayScenario("normal", undefined, undefined, undefined, { learning, rows: (r) => { rows = r; } });
  return { trace, rows };
}
const at = (r: Replay, kind: ScenarioEvent["kind"]) => r.trace.find((e) => e.kind === kind)?.at ?? Number.NaN;
const kinds = (r: Replay) => r.trace.map((e) => e.kind);

let live: Replay;
let learning: Replay;
beforeAll(async () => {
  live = await run(false);
  learning = await run(true);
}, 120_000);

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

describe("시나리오 2 ① 관찰 학습", () => {
  it("관찰 학습 중에는 TV 규칙이 끄지 않는다: 「사용자 퇴장 확인」 · 「끄기 실행」 줄과 끄기 명령이 없고, 「시청 종료 · <구역> → 자리 떠남」은 뜬다", () => {
    expect(learning.rows.some((r) => r.name === "사용자 퇴장 확인" || r.name === "끄기 실행")).toBe(false);
    expect(kinds(learning)).not.toContain("tv_off");
    expect(learning.rows.find((r) => r.name === "시청 종료")).toMatchObject({ output: "자리 떠남" });
  });
});

describe("시나리오 3 한 저녁(실제 모드, 관찰 학습 끔)", () => {
  it("① 컵을 두고 일어나면 다음 활동을 확인하는 동안 컵은 그대로다: 확인 중 → TV 시청을 본 뒤에야 식탁으로 간다", () => {
    expect(at(live, "checking")).toBeLessThan(at(live, "watch"));
    for (const k of ["table_go", "pick"] as const) expect(at(live, k)).toBeGreaterThanOrEqual(at(live, "watch"));
  });

  it("③ TV를 보는 동안 컵을 치운다: 식탁 → 집기 → 싱크대 → 놓기가 한 활동이고, 치우는 동안 TV는 꺼지지 않는다", () => {
    const steps = live.rows.filter((r) => r.kind === "EXECUTION");
    expect(new Set(steps.map((r) => r.activity_id)).size).toBe(1);
    expect(steps.map((r) => r.name)).toEqual(["이동 안내", "집기 안내", "이동 안내", "배치 안내"]);
    expect(kinds(live).slice(kinds(live).indexOf("table_go"), kinds(live).indexOf("plan_done") + 1)).toEqual(["table_go", "pick", "sink_go", "place", "in_sink", "plan_done"]);
    expect(at(live, "tv_off")).toBeGreaterThan(at(live, "plan_done"));
  });

  it("④ 정리 뒤 거실 대기 자리로 가서 기다리고, 사용자가 소파를 떠난 뒤에 TV를 끈다", () => {
    const after = live.trace.filter((e) => e.at >= at(live, "plan_done"));
    expect(after.find((e) => e.kind === "return")?.id).toBe("living_standby");
    expect(after.map((e) => e.kind).filter((k) => ["return", "standby", "left", "tv_off"].includes(k))).toEqual(["return", "standby", "left", "tv_off"]);
  });
});

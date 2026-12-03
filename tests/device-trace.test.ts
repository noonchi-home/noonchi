// 가전 도구 실행 줄(src/server/home/device-trace.ts tracedRun): 서버와 시험 재생이 같이 쓴다. 어느 활동에 묶이는지를 본다.
import { describe, expect, it } from "vitest";
import type { PlanView } from "../src/contract/plan.js";
import { tracedRun } from "../src/server/home/device-trace.js";
import { HomeTrace } from "../src/server/home/trace.js";

const plan = (status: PlanView["status"]) => ({ id: "plan:fsm-3", status, steps: [{ id: "plan:fsm-3:2", status: "active" }] }) as unknown as PlanView;
const runner = { run: async () => ({ ok: true }), confirm: async () => ({ ok: true }), cancel: () => {} };

it("TV 수신기는 명령을 받았고 전원 상태는 아직 모를 때 수신 결과를 기록한다", async () => {
  const t = new HomeTrace("b:h#1", () => 10, () => {});
  const reply = {ok:false,unverified:true as const,data:"recording_received"};
  const run = tracedRun({trace:()=>t, plans:{current:()=>null},kindOf:()=>"tv"}, {...runner,run:async()=>reply});
  expect(await run.run("turn_off","tv_1",{},()=>true,"off-1","tv_rule")).toBe(reply);
  expect(t.snapshot().rows.at(-1)).toMatchObject({output:"명령 수신"});
});

it("관찰 당시 설비 상태를 해당 Trace 한 건에 남긴다", () => {
  const t = new HomeTrace("b:h#1", () => 10, () => {});
  t.changes([{ kind: "fixture", subject: "oven_room", at_ms: 5, meaningful: true, state: "not_in_use", text: "비공개 입력" }]);
  t.changes([{ kind: "gone", subject: "cup_1", at_ms: 7, meaningful: true, text: "비공개 입력" }]);
  const rows = t.snapshot().rows;
  expect(rows.map(row => row.observation)).toEqual([
    { kind: "fixture", subject: "oven_room", state: "not_in_use" },
    { kind: "gone", subject: "cup_1" },
  ]);
  expect(JSON.stringify(rows)).not.toContain("비공개 입력");
});

describe("가전 도구 줄의 활동", () => {
  it("TV 규칙 끄기는 컵 계획이 열려 있어도 그 요청 활동의 「끄기 실행」이고, 까닭 없는 가전 도구는 열린 계획 단계에 붙는다", async () => {
    const t = new HomeTrace("b:h#1", () => 1, () => {});
    t.event("pick", { plan_id: "plan:fsm-3", step_id: "plan:fsm-3:1", object_id: "cup_1" }, "step_done");
    const run = tracedRun({ trace: () => t, plans: { current: () => plan("running") }, kindOf: () => "tv" }, runner);
    await run.run("turn_off", "tv_1", {}, () => true, "tv:4", "tv_rule");
    await run.run("turn_on", "tv_1", {}, () => true, "tv:5");
    const rows = t.snapshot().rows;
    const off = rows.find((r) => r.name === "끄기 실행")!;
    expect(off).toMatchObject({ input: "TV", output: "가전 응답 확인", refs: { request_id: "tv:4", object_id: "tv_1" } });
    expect(off.refs.plan_id).toBeUndefined();
    expect(off.activity_id).not.toBe(rows[0]!.activity_id);
    expect(rows.find((r) => r.name === "가전 도구")).toMatchObject({ refs: { plan_id: "plan:fsm-3", step_id: "plan:fsm-3:2" }, activity_id: rows[0]!.activity_id });
  });
  it("끝난 계획에는 붙이지 않고 요청 id로 묶는다", async () => {
    const t = new HomeTrace("b:h#1", () => 1, () => {});
    t.event("pick", { plan_id: "plan:fsm-3", step_id: "plan:fsm-3:1", object_id: "cup_1" }, "step_done");
    const run = tracedRun({ trace: () => t, plans: { current: () => plan("done") }, kindOf: () => "tv" }, runner);
    await run.run("turn_on", "tv_1", {}, () => true, "tv:5");
    const row = t.snapshot().rows.find((r) => r.name === "가전 도구")!;
    expect(row.refs).toMatchObject({ request_id: "tv:5", object_id: "tv_1" });
    expect(row.refs.plan_id).toBeUndefined();
    expect(row.activity_id).not.toBe(t.snapshot().rows[0]!.activity_id);
  });
});

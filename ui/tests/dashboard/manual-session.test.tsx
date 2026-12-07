import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ManualEntry, ManualSignal, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";
import { recordedTraceAt } from "../../src/dashboard/session-trace";
import type { SessionTraceRevision, TraceRow } from "../../../src/contract/trace.ts";
import { ManualFilm, ManualSessionPane } from "../../src/dashboard/ManualSessionPane";
import { deliveriesThrough, filmSegment, historyAt, recordingAt, sessionTimeline, START } from "../../src/dashboard/manual-timeline";
import { useManualSession } from "../../src/dashboard/use-manual-session";
import { recordedPhoneCommand } from "../../src/dashboard/recorded-phone-command";

const initial: ManualSnapshot = {
  session: "resident", home: "test", seq: 0, versions: { fsm: 0, policy: 0 }, fsm: { states: [], edges: [] },
  catalog: { states:[], signals:[], actions:[] },
  policy: {context:"cup_left_on_table", compare:["contents","next_activity"], priority:["inspect_cup","observe_next"], reconsiderOn:[]},
  runtime: { current: null, timer: null, tv: null, cup: null, decision: null }, entries: [],
};
const entry = { seq:1, atMs:1000, versions:{fsm:1,policy:0}, runtime:initial.runtime };
const current: ManualSnapshot = {...initial,seq:1,versions:entry.versions,entries:[entry],fsm:{states:["watching","watch_ended"],edges:[]}};
const received: StoredNodeDelivery = { id:2, event:"node_delivery",session:"resident",seq:1,from:"act",to:"devices",
  topic:"/device/command",issued_ms:1000,received_ms:1001,message:"TV 끄기 요청",command_id:"one",status:"requested" };

it("shows the records in order (the card keeps as many as fit), replacing an earlier pending row when its completion arrives", () => {
  const pending: TraceRow = {id:"a", rev:1, activity_id:"a", refs:{}, kind:"LLM", name:"FSM 판단",
    input:"집 상태 · 습관", output:"결과 대기 중", state:"pending", started_ms:1234, ended_ms:null};
  const kinds: TraceRow["kind"][] = ["AGENT","OBSERVATION","TOOL","EXECUTION","GUARDRAIL"];
  const later: TraceRow[] = kinds.map((kind, i) => ({
    ...pending, id:"b" + i, kind, name:"기록 " + (i + 1), state:"done", output:"확인",
  }));
  const completed: TraceRow = {...pending, rev:2, ended_ms:1240, output:"시청 종료", state:"done"};
  const revisions: SessionTraceRevision[] = [
    {id:1, atMs:1200, seq:1, session:"r", row:{...pending,id:"earlier"}},
    ...[pending, ...later, completed].map((row, i) => ({id:i+2, atMs:1234+i, seq:2, session:"r", row})),
  ];
  const at = (ms: number) => recordedTraceAt(revisions, {key:"test",seq:2,atMs:ms,archiveStartSeq:2}, 1230);
  const view = render(<SessionAgentTrace rows={at(1233)} />);
  expect(screen.getByRole("cell", {name:"no trace"})).toBeVisible();
  expect(screen.getAllByRole("columnheader").map(c => c.textContent)).toEqual(["NAME","INPUT","OUTPUT"]);
  // 결과가 오기 전 줄의 출력은 「pending」이다(기록 글 「결과 대기 중」). 표에 없는 글은 받은 그대로다
  const shown = (row: TraceRow) => [row.kind === "LLM" ? "Check" : "Unknown", row.input, row.state === "pending" ? "pending" : row.output];
  for (let count = 1; count <= 6; count++) {
    const visible = [pending, ...later].slice(0, count);
    view.rerender(<SessionAgentTrace rows={at(1233+count)} />);
    expect(screen.getAllByRole("cell").map(c => c.textContent))
      .toEqual(visible.flatMap(shown));
  }
  view.rerender(<SessionAgentTrace rows={at(1240)} />);
  expect(screen.getAllByRole("cell").map(c => c.textContent))
    .toEqual([...later, completed].flatMap(shown));
  expect(screen.getAllByRole("row")).toHaveLength(7);
  expect(screen.queryByText("pending")).toBeNull();
  view.rerender(<SessionAgentTrace rows={at(1234)} />);
  expect(screen.getByRole("cell", {name:"pending"})).toBeVisible();
  expect(screen.queryByText("시청 종료")).toBeNull();
});

it("재생 시점의 Agent Trace는 장면 그래프·현재 판단 카드와 같은 사건 차례로 자른다: 근거 사진 시각보다 늦게 기록된 Trigger·판단 줄도 보인다(02 32.4초)", () => {
  // 02 기록(resident-run-U1203a): 자리 떠남 근거 사진 464758(영상 29.97초), Trigger·판단 줄 기록 467579(사건 525·527).
  // 32.4초 화면은 사건 544(사진 시각 465400)에 놓여 장면 그래프 Trigger 띠·현재 판단은 이미 자리 떠남·TV 끄기다
  const trace = (id: number, atMs: number, name: string, output: string): SessionTraceRevision => ({ id, atMs, seq: 0, session: "r",
    row: { id: "row" + id, activity_id: "a", rev: 1, refs: {}, kind: "AGENT", name, input: "", output, started_ms: null, ended_ms: null, state: "done" } });
  const revisions = [trace(211, 449_723, "Trigger 인식", "앉음(소파)"), trace(525, 467_579, "Trigger 인식", "자리 떠남(소파)"),
    trace(527, 467_579, "FSM 이동", "TV 시청 끝"), trace(600, 465_000, "Trigger 인식", "사람 사라짐")];
  const at544 = { key: "delivery-544", seq: 0, atMs: 467_620, delivery: { ...received, id: 544, seq: 0 }, playbackCaptureMs: 465_400 };
  expect(recordedTraceAt(revisions, at544, 0).map(r => r.output)).toEqual(["앉음(소파)", "자리 떠남(소파)", "TV 시청 끝"]);
  // trace 판에 놓인 시점(사건 사이 보간 자리)은 그 판까지다
  expect(recordedTraceAt(revisions, { key: "trace-525", seq: 0, atMs: 467_579, trace: revisions[1]!, playbackCaptureMs: 465_300 }, 0)
    .map(r => r.output)).toEqual(["앉음(소파)", "자리 떠남(소파)"]);
});

it("shows the archived viewing evidence on the TV State and Timer only after their matching frame is recorded", () => {
  const sofa: TraceRow = { id: "run:28", activity_id: "run:activity-1", rev: 1, refs: {}, kind: "AGENT",
    name: "Trigger 인식", input: "사람1 앉아 있다 소파1 시작", output: "앉음(소파)", state: "done", started_ms: null, ended_ms: null };
  const revisions = [{ id: 703, seq: 0, session: "09-7", atMs: 4300, row: sofa }];
  const observation: StoredNodeDelivery = { id: 710, event: "node_delivery", seq: 0, session: "09-7", from: "world", to: "goal",
    topic: "/world/tv_watching", message: "사용자가 TV를 시청함", device_id: "tv_1", issued_ms: 4280, received_ms: 4310, observed_ms: 3900,
    recording: { ref: "a".repeat(64), offsetMs: 39605 } };
  const judgment: StoredNodeDelivery = { ...observation, id: 711, from: "userfsm", to: "brain", topic: "/userfsm/happened",
    message: "sat down(sofa)", issued_ms: 4299, received_ms: 4320, userfsm: { trigger: "sat down(sofa)", state: "drinking ongoing",
      evidence: { subject: "person", relation: "sitting_on", object: "sofa", change: "start" },
      happened: [{ t: 3900, kind: "ignore", trigger: "sat down(sofa)" }] } };
  const at = (delivery: StoredNodeDelivery, events: StoredNodeDelivery[]) => {
    const point = { key: `delivery-${delivery.id}`, seq: 0, atMs: delivery.received_ms, delivery };
    return <SessionAgentTrace rows={recordedTraceAt(revisions, point, 0)} deliveries={deliveriesThrough(events, point)} />;
  };
  const events = [observation, judgment];
  const view = render(at(observation, events));
  expect(screen.getByText("sat down(sofa)")).toBeVisible();
  expect(screen.queryByText("tv_watching")).toBeNull();
  view.rerender(at(judgment, [{ ...observation, recording: { ref: "b".repeat(64), offsetMs: 39605 } }, judgment]));
  expect(screen.queryByText("tv_watching")).toBeNull();
  view.rerender(at(judgment, [{ ...observation, topic: "/device/changes", power: "on" }, judgment]));
  expect(screen.queryByText("tv_watching")).toBeNull();
  view.rerender(at(judgment, [observation, { ...judgment, issued_ms: 4301 }]));
  expect(screen.queryByText("tv_watching")).toBeNull();
  view.rerender(at(judgment, events));
  const row = screen.getByRole("cell", { name: "sat down(sofa)" }).closest("tr")!;
  expect(row).toHaveAttribute("data-trace-row", sofa.id);
  expect(within(row).getByText("tv_watching")).toHaveAttribute("title", "TV watching observed in the same frame");

  const power = { ...revisions[0]!, id: 714, atMs: 4340, row: { ...sofa, id: "run:29", input: "가전 신호", output: "TV 켜짐" } };
  const snapshot = { ...power, id: 715, row: { ...power.row, id: "run:30", name: "사용자 FSM 판단", input: "TV 켜짐", output: "음수 중" } };
  const cutoff = { key: "trace-715", seq: 0, atMs: 4340, trace: snapshot };
  const current = recordedTraceAt([...revisions, power, snapshot], cutoff, 0);
  view.rerender(<SessionAgentTrace rows={current} deliveries={deliveriesThrough(events, cutoff)} />);
  expect(screen.queryByRole("cell", { name: "drinking ongoing" })).toBeNull();
  expect(screen.queryByRole("cell", { name: "watching_tv ongoing" })).toBeNull();

  const stop = { ...snapshot, id: 716, row: { ...snapshot.row, id: "run:31", output: "타이머 멈춤" } };
  const state = { ...snapshot, id: 717, row: { ...snapshot.row, id: "run:32", output: "TV 시청 중" } };
  const after = { ...cutoff, key: "trace-717", trace: state };
  const traced = recordedTraceAt([...revisions, power, snapshot, stop, state], after, 0);
  const renderAt = (deliveries: StoredNodeDelivery[]) => <SessionAgentTrace rows={traced} deliveries={deliveriesThrough(deliveries, after)} />;
  view.rerender(renderAt(events));
  for (const output of ["watching_tv ongoing", "Stop_Timer"]) {
    const line = screen.getByRole("cell", { name: output }).closest("tr")!;
    for (const fact of ["tv on", "sitting_on", "sofa", "tv_watching"]) expect(within(line).getByText(fact)).toBeVisible();
  }
  view.rerender(renderAt([judgment]));
  expect(screen.queryByText("tv_watching")).toBeNull();
});

it("Agent Trace는 들어가는 최신 행을 시간순으로 선택하고, 폭이 넓어져 줄바꿈이 풀리면 이전 행도 다시 보인다", () => {
  const base: TraceRow = {id:"r0", rev:1, activity_id:"a", refs:{}, kind:"OBSERVATION", name:"물건 상태 변화",
    input:"컵", output:"불투명", state:"done", started_ms:1, ended_ms:1};
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...base, id: "r" + i }));
  let width = 480, height = 380;
  const rowHeight = () => width < 800 ? 80 : 40;
  const card = (el: Element) => el.classList.contains("monitor-agent-trace");
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const scroll = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? 60 + this.querySelectorAll("tbody tr").length * rowHeight() : 0;
  });
  const client = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? height : 0;
  });
  const clientWidth = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return card(this) ? width : 0;
  });
  const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return DOMRect.fromRect({ height: this.tagName === "TR" ? rowHeight() : 0 });
  });
  const shown = () => screen.getAllByRole("row").slice(1).map(r => r.getAttribute("data-trace-row"));
  try {
    render(<SessionAgentTrace rows={rows} />);
    expect(shown()).toEqual(["r6", "r7", "r8", "r9"]);
    width = 806;
    height = 600;
    act(resize);
    expect(shown()).toEqual(["r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"]);
    expect(screen.getAllByRole("row").at(-1)).toHaveAttribute("aria-current", "true");
    height = 180;
    act(resize);
    expect(shown()).toEqual(["r7", "r8", "r9"]);
    height = 80;
    act(resize);
    expect(shown()).toEqual(["r9"]);
  } finally {
    scroll.mockRestore(); client.mockRestore(); clientWidth.mockRestore(); box.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("writes each observation's own subject and result inline and preserves legacy and action results", () => {
  const oven: TraceRow = {id:"oven", activity_id:"a", rev:1, refs:{object_id:"oven_room"}, kind:"OBSERVATION",
    name:"물건 상태 변화", input:"대상 관찰", output:"상태 변화 확인", started_ms:null, ended_ms:null, state:"done",
    observation:{kind:"fixture", subject:"oven_room", state:"not_in_use"}};
  const cup: TraceRow = {...oven, id:"cup", refs:{object_id:"cup_1"},
    observation:{kind:"state", subject:"cup_1", state:"in_hand"}};
  const person: TraceRow = {...oven, id:"person", name:"사용자 상태 변화", refs:{},
    observation:{kind:"person_gone", subject:"person"}};
  const legacy: TraceRow = {...oven, id:"legacy", observation:undefined};
  const failed: TraceRow = {...legacy, id:"fail", kind:"EXECUTION", name:"TV 끄기", input:"TV 전원 확인",
    output:"카메라 확인 실패", state:"failed"};
  // 오븐 같은 설비 줄은 지금 판단의 대상일 때만 보인다
  const view = render(<SessionAgentTrace rows={[oven, cup, person, legacy, failed]} targets={["oven_room"]} />);
  const cells = () => screen.getAllByRole("row").slice(1).map(row =>
    within(row).getAllByRole("cell").map(cell => cell.textContent));
  // 관찰 줄은 대상 id와 상태 키 그대로, 옛 줄·실행 줄은 같은 표의 원래 이름이다. 표에 없는 글은 받은 그대로다
  expect(cells()).toEqual([
    ["Trigger","oven_room","not_in_use"],
    ["Trigger","cup_1","in_hand"],
    ["Trigger","person","person_gone"],
    ["Trigger","target watch","changed"],
    ["Do","TV 전원 확인","카메라 확인 실패"],
  ]);
  view.rerender(<SessionAgentTrace rows={[oven, cup, person]} targets={["oven_room"]} />);
  expect(cells()).toEqual([
    ["Trigger","oven_room","not_in_use"],
    ["Trigger","cup_1","in_hand"],
    ["Trigger","person","person_gone"],
  ]);
  const goal: TraceRow = {...legacy, id:"goal", kind:"AGENT", name:"목표 준비", input:"컵 치우기 · 컵 12 · 식탁", output:"다음 활동 관찰 중"};
  view.rerender(<SessionAgentTrace rows={[goal]} />);
  expect(cells()).toEqual([["Plan","clear cup · cup_12 · dining_table","goal_checking"]]);
  view.rerender(<SessionAgentTrace rows={[oven, cup, person, legacy, failed]} targets={["oven_room"]} />);
  const cancelled: TraceRow = {...failed, state:"cancelled", output:"사용자 요청으로 중단"};
  view.rerender(<SessionAgentTrace rows={[cancelled]} />);
  expect(screen.getByRole("cell", {name:"사용자 요청으로 중단"})).toHaveAttribute("title","cancelled");
  expect(screen.queryByText("in_hand")).toBeNull();
});

function Screen() {
  const session=useManualSession(0);
  return session.latest ? <ManualSessionPane session={session}/> : null;
}
afterEach(() => vi.unstubAllGlobals());
afterEach(() => vi.restoreAllMocks());

const original = "cb".repeat(32);
function observed(seq:number, atMs:number, offsetMs:number, signal:ManualSignal, ref=original):ManualEntry {
  return {...entry,seq,atMs,observation:{atMs,scene:"거실",actor:"resident",target:"tv",signal,
    evidence:{medium:"external",ref:"sha256:"+ref,offsetMs}},
    runtime:{...initial.runtime,tv:{id:"tv",power:signal==="tv_off"?"off":"on",viewers:"empty",left:true,sent:false}}};
}
function captured(id:number, seq:number, observedMs:number, receivedMs:number, offsetMs:number):StoredNodeDelivery {
  return {...received,id,seq,from:"perception",to:"world",message:"장면 수신",topic:"/perception/scene",
    observed_ms:observedMs,received_ms:receivedMs,recording:{ref:original,offsetMs}};
}

it("세션의 trace 판 어디에든 사용자 FSM 줄이 있으면 사용자 FSM 기록이다(Agent Trace는 기록 처음부터 사용자 FSM 흐름 줄만)", async () => {
  const trace = (id: number, kind: TraceRow["kind"], name: string): SessionTraceRevision => ({ id, atMs: 1000 + id, seq: 1, session: "resident",
    row: { id: "r" + id, activity_id: "a" + id, rev: 1, refs: {}, kind, name, input: "", output: "", started_ms: null, ended_ms: null, state: "done" } });
  let revisions = [trace(1, "OBSERVATION", "사용자 상태 변화")];
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.includes("/bus?") ? { events: [], trace: revisions.filter(r => r.id > Number(/traceAfterId=(\d+)/.exec(url)?.[1] ?? 0)) } : current))));
  const hook = renderHook(({ connection }) => useManualSession(connection), { initialProps: { connection: 0 } });
  await waitFor(() => expect(hook.result.current.latest?.seq).toBe(1));
  expect(hook.result.current.userFsmRecord).toBe(false);
  revisions = [...revisions, trace(2, "AGENT", "Trigger 인식")];
  hook.rerender({ connection: 1 });
  await waitFor(() => expect(hook.result.current.userFsmRecord).toBe(true));
});

it("keeps seat occupancy in the observations and shows only the person's activity in the state card", async () => {
  const entries = [observed(1, 2000, 2000, "viewing_area_empty")];
  const tvOn: StoredNodeDelivery = { id:4, event:"node_delivery", session:"resident", seq:1, from:"devices", to:"world",
    topic:"/device/changes", device_id:"tv", message:"TV 켜짐", power:"on", state_source:"video", status:"observed",
    issued_ms:1000, received_ms:1000, observed_ms:1000, recording:{ref:"sha256:"+original,offsetMs:1000} };
  const judged: StoredNodeDelivery = { id:5, event:"node_delivery", session:"resident", seq:1, from:"userfsm", to:"recorder", topic:"/userfsm/happened",
    issued_ms:2100, received_ms:2101, message:"left seat(sofa)", observed_ms:2000, userfsm:{ trigger:"left seat(sofa)", happened:[
      { t:2000, kind:"move", trigger:"left seat(sofa)", from:"watching_tv ongoing", to:"watching_tv done" },
      { t:2000, kind:"action", trigger:"left seat(sofa)", action:"turn off tv" }],
      state:"watching_tv done" } };
  const events = [tvOn, judged];
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.includes("/bus?") ? { events } :
      { ...current, runtime:{...current.runtime,current:"watch_ended"}, seq: entries.at(-1)!.seq, entries }))));
  const hook = renderHook(({ connection }) => useManualSession(connection), { initialProps: { connection: 0 } });
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(1));
  const pane = render(<ManualSessionPane session={hook.result.current}/>);
  const person = () => screen.getByRole("button", {name:/User state/});
  const decision = () => screen.getByRole("region", {name:"현재 판단"});
  expect(screen.queryByRole("heading", {name:"공간 상태"})).toBeNull();
  expect(person()).toHaveTextContent("watching_tv done");
  expect(person()).not.toHaveTextContent("viewing_area_empty");
  expect(decision()).toHaveTextContent("대기");
  expect(decision()).toHaveTextContent("시청 구역이 비었는지 확인하고 있어요");

  const offer: StoredNodeDelivery = { id:6, event:"node_delivery", session:"resident", seq:1, from:"brain", to:"manager",
    topic:"/brain/tv_intent", device_id:"tv", status:"offer", message:"TV 끄기", task_id:"tv-off",
    issued_ms:5000, received_ms:5000 };
  const command: StoredNodeDelivery = { ...received, id:7, device_id:"tv", command_id:offer.task_id, issued_ms:5100, received_ms:5100 };
  const receipt: StoredNodeDelivery = { ...command, id:8, from:"devices", to:"act", topic:"/device/result", message:"가전 명령 결과",
    status:"unknown", disposition:"recording_received", issued_ms:5200, received_ms:5200 };
  events.push(offer, command, receipt);
  hook.rerender({ connection: 1 });
  await waitFor(() => expect(hook.result.current.through.at(-1)?.id).toBe(receipt.id));
  pane.rerender(<ManualSessionPane session={hook.result.current}/>);
  expect(decision()).toHaveTextContent("TV 끄기 명령이 접수됐어요");
  expect(decision()).not.toHaveTextContent("TV가 꺼진 걸 확인했어요");

  events.push({ ...tvOn, id:9, seq:2, message:"TV 꺼짐", power:"off", command_id:command.command_id,
    issued_ms:7000, received_ms:7000, observed_ms:7000, recording:{ref:"sha256:"+original,offsetMs:7000} });
  entries.push({ ...observed(2, 7000, 7000, "tv_off"), observation:{ atMs:7000, scene:"거실", actor:"device", target:"tv",
    signal:"tv_off", evidence:{ medium:"video",ref:"sha256:"+original,offsetMs:7000 } } });
  hook.rerender({ connection: 2 });
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(2));
  pane.rerender(<ManualSessionPane session={hook.result.current}/>);
  expect(decision()).toHaveTextContent("TV가 꺼진 걸 확인했어요");

  entries.push(observed(3, 8000, 8000, "viewer_present"));
  hook.rerender({ connection: 3 });
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(3));
  pane.rerender(<ManualSessionPane session={hook.result.current}/>);
  expect(person()).not.toHaveTextContent("viewing_area_empty");
  expect(person()).toHaveTextContent("watching_tv done");
  expect(person()).not.toHaveTextContent("viewer_present");
});

it("steps to the snapshot known at capture, preserving the later bus receipt and the live policy", async () => {
  const empty=observed(59,1795900595837,108020,"viewing_area_empty");
  const on=observed(60,1795900597952,112017,"tv_on");
  const off=observed(61,1795900598066,112517,"tv_off");
  const clicked:ManualEntry={...off,seq:62,atMs:1795900598098,observation:undefined,versions:{fsm:2,policy:1},
    reflection:{before:off.versions,after:{fsm:2,policy:1},reason:[],comparisons:[],reviewedEvidence:[],evidence:[],
      independentValidation:false,evaluation:"offline_replay",executionEntries:[]}};
  const entries=[empty,on,off,clicked];
  const robot={...received,id:500,seq:59,received_ms:1795900597000,robot_state:"move" as const};
  const events=[{...robot,id:499,received_ms:1795900596100},robot,
    captured(939,61,1795900596927,1795900598096,110478),captured(941,62,1795900596927,1795900598099,110478)];
  const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{
    if(init?.method==="POST") throw new Error("unexpected write");
    const seq=Number(url.match(/\?seq=(\d+)$/)?.[1]??62);
    const e=entries.find(row=>row.seq===seq);
    return new Response(JSON.stringify(url.includes("/bus?")?{events}:e?{...current,seq,
      runtime:e.runtime,versions:e.versions,entries:entries.filter(row=>row.seq<=seq)}:initial));
  });
  vi.stubGlobal("fetch",fetcher);
  const hook=renderHook(()=>useManualSession(0));
  await waitFor(()=>expect(hook.result.current.shown?.versions.policy).toBe(1));
  act(()=>hook.result.current.seek(hook.result.current.count-1));
  await waitFor(()=>expect(hook.result.current.shown?.seq).toBe(59));
  const view=hook.result.current;
  expect(view.through.at(-1)?.id).toBe(941);
  expect(view.stateDeliveries.map(e=>e.id)).toEqual([499]);
  expect(view.shown?.runtime.tv?.power).toBe("on");
  expect(view.shown?.entries.at(-1)?.observation?.signal).toBe("viewing_area_empty");
  expect(view.shown?.versions.policy).toBe(0);
  expect(view.shown?.entries.some(row=>row.reflection)).toBe(false);
  act(()=>hook.result.current.seek(view.index-1));
  await waitFor(()=>expect(hook.result.current.shown?.seq).toBe(62));
  expect(hook.result.current.shown?.entries.at(-1)?.reflection).toBeTruthy();
  act(()=>hook.result.current.seek(view.index-2));
  await waitFor(()=>expect(hook.result.current.shown?.seq).toBe(59));
  expect(hook.result.current.through.at(-1)?.id).toBe(939);
  act(()=>hook.result.current.goLive());
  expect(hook.result.current.shown?.versions.policy).toBe(1);
  expect(fetcher.mock.calls.every(([,init])=>!init?.method||init.method==="GET")).toBe(true);
  hook.unmount();
});

it("uses the displayed original and clock during playback, without comparing offsets across recordings", () => {
  const entries=[observed(1,500,130000,"tv_on","ab".repeat(32)),observed(2,1000,10000,"tv_on"),
    observed(3,1100,12000,"tv_off")];
  const events=[captured(4,3,1050,1150,11000),captured(5,3,1200,1200,14000)];
  const point=sessionTimeline(entries,events).find(p=>p.delivery?.id===4)!;
  expect(recordingAt(current,point)?.seconds).toBe(11);
  expect(historyAt(entries,point,true).seq).toBe(2);
  expect(point.playback?.seconds).toBe(13);
  expect(historyAt(entries,point,false).seq).toBe(3);
  const ahead=captured(6,3,1150,1200,11000);
  const exact=sessionTimeline(entries,[ahead]).at(-1)!;
  expect(historyAt(entries,exact,true).seq).toBe(2);
  const unverified=sessionTimeline(entries,[{...ahead,recording:null}]).at(-1)!;
  expect(historyAt(entries,unverified,true).seq).toBe(3);
  const different=sessionTimeline(entries,[{...ahead,recording:{ref:"ef".repeat(32),offsetMs:1}}]).at(-1)!;
  expect(historyAt(entries,different,true).seq).toBe(3);
});

it("advances on the original media clock and resumes the remaining interval after pause", async () => {
  vi.useFakeTimers();
  try {
    const a={...received,topic:"/perception/scene",recording:{ref:"cd".repeat(32),offsetMs:2000},observed_ms:1100,received_ms:1100};
    const b={...a,id:3,recording:{...a.recording,offsetMs:4000},observed_ms:1200,received_ms:1200};
    const writes:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async (url:string,init?:RequestInit)=>{
      if (init?.method==="POST") writes.push(url);
      const events=url.includes("afterId=0")?[a,b]:[];
      return new Response(JSON.stringify(url.includes("/bus?")?{events}:current));
    }));
    const hook=renderHook(()=>useManualSession(0));
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    act(()=>hook.result.current.seek(2));
    act(()=>hook.result.current.toggle());
    await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
    expect(hook.result.current.point.delivery?.id).toBe(a.id);
    act(()=>hook.result.current.toggle());
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
    act(()=>hook.result.current.toggle());
    await act(async()=>{await vi.advanceTimersByTimeAsync(799);});
    expect(hook.result.current.point.delivery?.id).toBe(a.id);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1);});
    expect(hook.result.current.point.delivery?.id).toBe(b.id);
    expect(writes).toEqual([]);
    hook.unmount();
  } finally {vi.useRealTimers();}
});

it("shows the instruction in Vision from a socket send until replacement or clearing in the same take", () => {
  const plan = "plan:manual-1";
  const action = (id:number, to:string, topic:string, status:string, extra:Partial<StoredNodeDelivery> = {}):StoredNodeDelivery =>
    ({...received, id, from:to === "recorder" ? "phone" : "act", to, topic, status,
      task_id:plan, step_id:plan+":1", received_ms:id*100, ...extra});
  const send = (id:number, caption?:string|null) => action(id,"recorder","/phone/command_sent","sent",{caption});
  const change = (id:number,status:string,extra:Partial<StoredNodeDelivery> = {}) => action(id,"phone","/act/phone_changes",status,extra);
  const events = [
    captured(1,1,100,100,0), change(2,"received",{message:"식탁으로 이동해 주세요"}),
    send(3), change(4,"cleared",{task_id:"other-plan"}), send(5,"컵을 들어 주세요"), send(6,null),
    send(7,"싱크대로 이동해 주세요"), change(8,"cancelled"), send(9,"컵을 놓아 주세요"),
    change(10,"cleared"), send(11,"식탁으로 이동해 주세요"), captured(12,1,1200,1200,1100),
    {...captured(13,1,1300,1300,0), recording:{ref:"ef".repeat(32),offsetMs:0}},
  ];
  const points = sessionTimeline([],events);
  const show = (index:number) => <ManualFilm session={{latest:current, point:points[index]!, seekKey:null,
    playing:false, phoneCommand:recordedPhoneCommand(points,index,false)}}/>;
  const page = render(show(1));
  expect(page.container.querySelector("video")).toHaveClass("size-full", "object-cover");
  const line = () => page.container.querySelector("[data-phone-text]");
  for (const [i, text] of [null,null,"식탁으로 이동해 주세요","식탁으로 이동해 주세요","컵을 들어 주세요",null,
    "싱크대로 이동해 주세요",null,"컵을 놓아 주세요",null,"식탁으로 이동해 주세요","식탁으로 이동해 주세요",null].entries()) {
    page.rerender(show(i+1));
    expect(line()?.textContent ?? null).toBe(text);
  }
  page.rerender(show(3));
  expect(line()?.textContent).toBe("식탁으로 이동해 주세요");
  page.rerender(show(2));
  expect(line()).toBeNull();
  const stepChange = action(4, "recorder", "/robot/changes", "running", { from: "act",
    step: { plan_id: plan, number: 2, label: "컵 집기" } });
  const next = action(5, "recorder", "/phone/command_sent", "sent", {
    step_id: plan + ":2", caption: "컵을 들어 주세요", observed_ms: 510 });
  const advancing = sessionTimeline([], [events[0]!, send(3, "식탁으로 이동해 주세요"), stepChange, next,
    captured(6, 1, 600, 600, 500)]);
  const atSend = advancing.findIndex(point => point.delivery?.id === 5);
  const cursor = advancing[atSend]!;
  expect(recordedPhoneCommand(advancing, -1, false, cursor)).toBeNull();
  expect(recordedPhoneCommand(advancing, atSend - 1, false)).toBeNull();
  expect(recordedPhoneCommand(advancing, atSend, false, { ...cursor, playbackCaptureMs: 515 })).toBe("컵을 들어 주세요");
});

it("plays matched camera frames at their original speed and seeks the exact capture when stepping back", () => {
  const sha="10".repeat(32), other="fa".repeat(32);
  const camera=(id:number,receivedMs:number,capturedMs:number,ref:string,offsetMs:number):StoredNodeDelivery=>({
    ...received,id,received_ms:receivedMs,observed_ms:capturedMs,topic:"/perception/scene",recording:{ref,offsetMs},
  });
  const events=[
    camera(1,1000,950,sha,10000), camera(2,1020,950,sha,10000),
    {...received,id:3,received_ms:1060}, camera(4,1100,1060,sha,12000),
    camera(5,1120,950,sha,10000), camera(6,1140,1140,sha,14000),
    {...received,id:7,topic:"/perception/scene",observed_ms:1160,recording:null},
    {...received,id:8}, camera(9,1200,1200,other,3000),
  ];
  const points=sessionTimeline([],events).slice(1);
  expect(points[3]!.timeMs!-points[0]!.timeMs!).toBe(2000);
  expect(points[2]!.playback?.seconds).toBe(11);
  expect(recordingAt(current,points[2]!)).toBeNull();
  expect(recordingAt(current,points[4]!)?.seconds).toBe(10);
  expect(points[4]!.playback?.seconds).toBe(13);
  expect(points[6]!.playback).toBeUndefined();
  expect(points[7]!.playback).toBeUndefined();
  const delayedOther=camera(3,1050,890,other,400);
  const crossed=sessionTimeline([],[events[0]!,delayedOther,events[3]!]);
  expect(crossed[2]!.playback).toBeUndefined();
  expect(recordingAt(current,crossed[2]!)?.url).toContain(other);
  const seeks:number[]=[];
  const setTime=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"currentTime")!.set!;
  vi.spyOn(HTMLMediaElement.prototype,"currentTime","set").mockImplementation(function(this:HTMLMediaElement,s:number){
    seeks.push(s);
    setTime.call(this,s);
  });
  vi.spyOn(HTMLMediaElement.prototype,"readyState","get").mockReturnValue(1);
  vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>{});
  const show=(i:number,playing:boolean,exact=false)=><ManualFilm session={{latest:current,point:points[i]!,playing,seekKey:exact?points[i]!.key:null}}/>;
  const page=render(show(0,true));
  const video=()=>page.container.querySelector("video")!;
  setTime.call(video(),10.2);
  page.rerender(show(1,true));
  expect(seeks).toEqual([10]);
  setTime.call(video(),12);
  page.rerender(show(3,true));
  page.rerender(show(4,false,true));
  expect(video().currentTime).toBe(10);
  page.rerender(show(6,false,true));
  expect(page.container.querySelector("video")).toBeNull();
  page.rerender(show(8,false,true));
  expect(page.container.querySelector("video")?.src).toContain(other+".mp4");
  expect(video().currentTime).toBe(3);
});

it("plays a whole take when an observation reaches the journal after newer frames, and separates a later replay of the same file", () => {
  const off = observed(1, 8000, 3000, "tv_off");
  off.observation!.evidence.medium = "video";
  const first = captured(1, 0, 1000, 1100, 200);
  const events = [first, captured(2, 0, 3800, 4000, 3000), captured(3, 0, 7000, 7100, 6200),
    captured(4, 1, 8900, 9000, 8100)];
  const points = sessionTimeline([off], events);
  const film = filmSegment(points, original);
  expect(film[0]?.playback?.seconds).toBe(0.2);
  expect(film.at(-1)?.playback?.seconds).toBe(8.1);
  const cursor = film.find(p => p.key === "entry-1")!;
  expect(recordingAt(current, cursor)?.seconds).toBe(3);
  expect(cursor.playback!.seconds).toBeGreaterThanOrEqual(6.2);
  const times = film.map(p => p.playback!.seconds);
  expect(times).toEqual([...times].sort((a,b) => a-b));

  const both = sessionTimeline([off], [...events, captured(5, 1, 10000, 10100, 200), captured(6, 1, 12800, 12900, 3000)]);
  expect(filmSegment(both, original).map(p => p.key)).toEqual(["delivery-5", "delivery-6"]);
  expect(filmSegment(both, original, film[0]!.segment).map(p => p.key)).toEqual(film.map(p => p.key));
});

it("keeps the same original running across its first scene label and a source-timed simulated device signal", () => {
  const previous=observed(1,100,15000,"tv_on","ab".repeat(32));
  const first=observed(2,200,20000,"drinking"), cue=observed(3,390,39005,"tv_on"), next=observed(4,410,41007,"watching");
  for (const e of [first,cue,next]) e.observation!.scene="연속 시연";
  cue.observation!.evidence.medium="simulated";
  const lateFrame=captured(3,3,360,400,36000);
  const points=sessionTimeline([previous,first,cue,next],[captured(1,1,160,170,16864),captured(2,2,330,340,33757),lateFrame]);
  const start=points.find(p=>p.delivery?.id===1)!;
  const event=points.find(p=>p.key==="entry-3")!;
  const end=points.at(-1)!;
  expect(event.playback?.seconds).toBe(39.005);
  expect(recordingAt(current,event)).toBeNull();
  expect(end.segment).toBe(start.segment);
  expect(end.timeMs!-start.timeMs!).toBeCloseTo(41007-16864);
});

it("keeps the TV on while the source video stalls before the first dark frame", async()=>{
  vi.useFakeTimers();
  try {
    const on=observed(1,1000,112017,"tv_on"),off=observed(2,1030,112200,"tv_off");
    vi.stubGlobal("fetch",vi.fn(async(url:string)=>new Response(JSON.stringify(url.includes("/bus?")
      ? {events:[]} : url.endsWith("?seq=1") ? {...current,seq:1,entries:[on]} : {...current,seq:2,entries:[on,off]}))));
    const hook=renderHook(()=>useManualSession(0));
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    act(()=>hook.result.current.seek(1));
    const video=document.createElement("video");
    Object.defineProperties(video,{currentSrc:{value:"http://localhost/api/manual-learning/video/"+original+".mp4"},readyState:{value:3}});
    video.currentTime=112.064;
    hook.result.current.videoClock.current=video;
    act(()=>hook.result.current.toggle());
    await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
    expect(hook.result.current.point.key).toBe("entry-1");
    video.currentTime=112.201;
    await act(async()=>{await vi.advanceTimersByTimeAsync(150);});
    expect(hook.result.current.point.key).toBe("entry-2");
    hook.unmount();
  } finally {vi.useRealTimers();}
});

it("catches up to the video clock after a jump and keeps the complete event history", async () => {
  vi.useFakeTimers();
  try {
    const errors = vi.spyOn(console, "error");
    const first = observed(1, 1000, 1000, "tv_on");
    const overdue = Array.from({ length: 70 }, (_, i) => {
      const ms = 1010 + 10 * i;
      return captured(i + 1, 1, ms, ms, ms);
    });
    const future = captured(71, 1, 2000, 2000, 2000);
    const nextTake = captured(72, 1, 2500, 2500, 500);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
      url.includes("/bus?") ? { events: [...overdue, future, nextTake] } : { ...current, entries: [first] }))));
    const hook = renderHook(() => useManualSession(0));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    act(() => hook.result.current.seek(1));
    const video = document.createElement("video");
    Object.defineProperties(video, {
      currentSrc: { value: "http://localhost/api/manual-learning/video/" + original + ".mp4" },
      readyState: { value: 3 },
    });
    video.currentTime = 1;
    hook.result.current.videoClock.current = video;
    act(() => hook.result.current.toggle());

    video.currentTime = 1.8;
    await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(hook.result.current.point.key).toBe("delivery-70");
    expect(hook.result.current.through).toEqual(overdue);
    expect(hook.result.current.playing).toBe(true);
    expect(errors).not.toHaveBeenCalledWith(expect.stringContaining("Maximum update depth exceeded"));

    video.currentTime = 2;
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(hook.result.current.point.key).toBe("delivery-71");
    expect(hook.result.current.through).toEqual([...overdue, future]);
    hook.unmount();
  } finally { vi.useRealTimers(); }
});

it("seeks the saved film between two observations and rewinds the monitor to the matching observation", async()=>{
  vi.useFakeTimers();
  try {
    const on=observed(1,1000,1000,"tv_on"),off=observed(2,4000,4000,"tv_off");
    vi.stubGlobal("fetch",vi.fn(async(url:string)=>new Response(JSON.stringify(
      url.includes("/bus?") ? {events:[]} : {...current,seq:2,entries:[on,off]}))));
    const hook=renderHook(()=>useManualSession(0,original));
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    const video=document.createElement("video");
    Object.defineProperty(video,"duration",{value:10});
    hook.result.current.videoClock.current=video;
    act(()=>hook.result.current.seekFilmMs(4200));
    expect(hook.result.current.point.key).toBe("entry-2");
    act(()=>hook.result.current.seekFilmMs(2250));
    expect(video.currentTime).toBe(2.25);
    expect(hook.result.current.point.key).toBe("entry-1");
    expect(hook.result.current.playing).toBe(false);
    hook.unmount();
  } finally {vi.useRealTimers();}
});

it("과거 관찰은 원본 SHA와 그 장의 재생 시각으로 찾는다", () => {
  const sha = "a7".repeat(32);
  const observation = {scene:"식탁",atMs:1200,actor:"resident" as const,signal:"drinking" as const,target:"cup",
    evidence:{medium:"external" as const,ref:"sha256:"+sha,offsetMs:24100}};
  const view = {...current,entries:[{...entry,observation}]};
  expect(recordingAt(view,START)).toBeNull();
  expect(recordingAt(view,{seq:1,key:"entry-1",atMs:9000})).toEqual({url:"/api/manual-learning/video/"+sha+".mp4",seconds:24.1});
  const next = {...entry, seq:2, atMs:3000, observation:{...observation, scene:"다음 장면",evidence:{...observation.evidence,offsetMs:43000}}};
  const points=sessionTimeline([...view.entries,next],[{...received,received_ms:2200}]);
  expect(points[2]!.playback).toBeUndefined();
  expect(points[3]!.segment).not.toBe(points[1]!.segment);
});

it("실시간 모니터는 상태를 읽고 자기반성 버튼을 표시하지 않는다", async () => {
  const writes:unknown[]=[];
  const fetcher=vi.fn(async (url:string, init?:RequestInit) => {
    if (init?.method === "POST") writes.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(url.includes("/bus?") ? {events:[]} : initial),{status:200});
  });
  vi.stubGlobal("fetch",fetcher);
  render(<Screen/>);
  await screen.findByRole("button",{name:/User state/});
  expect(screen.queryByRole("button",{name:"자기반성하기"})).toBeNull();
  // Node Bus 카드는 없다. 노드 칸도 따로 늘어놓지 않는다
  expect(screen.queryByRole("region",{name:"Node Bus"})).toBeNull();
  for (const name of ["phone","devices","perception","world","brain","goal","manager","act"]) expect(screen.queryByText(name)).toBeNull();
  expect(writes).toEqual([]);
});

it("요청과 결과는 수신 순서로만 나타나며 초기 시점에는 메시지가 없다", () => {
  const reply = {...received,id:3,from:"devices",to:"act",topic:"/device/result",status:"done"};
  const points=sessionTimeline([entry],[received,reply]);
  expect(deliveriesThrough([received,reply],points[0]!)).toEqual([]);
  expect(deliveriesThrough([received,reply],points[2]!)).toEqual([received]);
  expect(deliveriesThrough([received,reply],points[3]!)).toEqual([received,reply]);
});

it("관찰 시점의 상태를 보여주고 재생 조작, 버전, 시나리오를 표시하지 않는다", async () => {
  const observedCup = observed(1, 1000, 40000, "drinking");
  observedCup.observation!.scene = "연속 시연";
  const later = { ...current, entries: [observedCup] };
  const fetcher = vi.fn(async (url:string, init?:RequestInit) => {
    if (init?.method === "POST") throw new Error("unexpected write");
    const value = url.includes("/bus?") ? {events:[received]} : url.endsWith("?seq=0") ? initial : later;
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal("fetch", fetcher);
  const hook = renderHook(() => useManualSession(0));
  await waitFor(() => expect(hook.result.current.latest?.seq).toBe(1));
  act(() => hook.result.current.seek(0));
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(0));
  const page = render(<ManualSessionPane session={hook.result.current} />);
  expect(screen.getByRole("button", {name:/Robot state/}).querySelector("strong")).toHaveTextContent("—");
  fireEvent.click(screen.getByRole("button",{name:/User state/}));
  expect(screen.getByRole("dialog")).toHaveTextContent("아직 학습한 활동 없음");
  expect(screen.getByRole("dialog")).not.toHaveTextContent("TV 시청 끝");
  page.unmount();
  act(() => hook.result.current.seek(hook.result.current.count - 1));
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(1));
  render(<ManualSessionPane session={hook.result.current} />);
  expect(screen.getByRole("region", {name:"현재 판단"})).toHaveTextContent(/마시|마셨/);
  for (const name of ["이전", "일시정지", "재생", "다음", "현재로", "반성 기록", "자기반성하기"]) {
    expect(screen.queryByRole("button", {name})).toBeNull();
  }
  expect(screen.queryByText(/연속 시연|FSM v|40\.00s|외부 관찰 기록|작업 진행/)).toBeNull();
  expect(fetcher.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
});

it("carries the last recorded robot state into a clip without importing older bus traffic or future states", async () => {
  const boundary: ManualEntry = { ...entry, seq:2, atMs:2000, replayBoundary:{
    edge:"first", scene:"거실", frame:0, evidence:{medium:"video",ref:original,offsetMs:0},
  }};
  const next = observed(3,3000,1000,"watching");
  const prior: StoredNodeDelivery = {...received, seq:1, id:3, received_ms:1500,
    from:"act", to:"recorder", topic:"/robot/changes", robot_state:"standby"};
  const later = {...prior, seq:3, id:7, received_ms:3300, robot_state:"move" as const};
  const entries = [entry,boundary,next];
  vi.stubGlobal("fetch", vi.fn(async (url:string) => new Response(JSON.stringify(url.includes("/bus?")
    ? {events:[received,prior,later]} : {...current,seq:url.endsWith("?seq=2") ? 2 : 3,entries}))));
  const hook = renderHook(() => useManualSession(0));
  await waitFor(() => expect(hook.result.current.latest?.seq).toBe(3));
  act(() => hook.result.current.seek(hook.result.current.points.findIndex(p => p.key==="entry-2")));
  await waitFor(() => expect(hook.result.current.shown?.seq).toBe(2));
  render(<ManualSessionPane session={hook.result.current}/>);
  expect(screen.getByRole("button",{name:/Robot state/})).toHaveTextContent("standby");
  fireEvent.click(screen.getByRole("button",{name:/Robot state/}));
  expect(screen.getByRole("dialog")).not.toHaveTextContent("이동 중");
});

it("기록기가 받은 로봇 상태는 상태 카드를 갱신한다", async () => {
  const robot: StoredNodeDelivery = { ...received, id: 3, from: "act", to: "recorder", topic: "/robot/changes",
    message: "로봇 상태 변경", robot_state: "move" };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes("/bus?") ? { events: [received, robot] } : current))));
  render(<Screen/>);
  await waitFor(() => expect(screen.getByRole("button", {name: /Robot state/})).toHaveTextContent("move"));
  expect(screen.queryByText(/→ recorder/)).toBeNull();
});

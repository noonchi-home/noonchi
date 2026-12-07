// 대시보드가 서버 자료(/events·health)를 화면에 잇는다: 할 일 진행도·말풍선 카드·마스코트 방향·시간 줄 카드·대시보드 폰 칸 영상과 YOLO 상자·설정의 연결 상태.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { DeviceView, HealthView, ServerMessage } from "../../../src/contract/events.ts";
import { Dashboard } from "../../src/dashboard/Dashboard";
import { planAt as testPlanAt } from "./fixtures";

const dashboardTestWorld = () => ({ at_ms: 950, frame_ms: 950, vlm_missing: 0, yolo_missing: 0,
  eye: null, fixtures: [], devices: [], objects: [{ id: "cup_1", cls: "cup", label: "컵",
    visible: true, status: "seen", surface: "table", position: [8, 0.8, 4], room: "living", last_seen_ms: 950, since_ms: 950, facts: {} }],
  person: { visible: true, since_ms: 950, last_seen_ms: 950,
    count: 1, position: [8, 4], position_ms: 950, room: "living", room_label: "거실", near: [], holding: [], facts: {}, answered_ms: null },
}) as unknown as Extract<ServerMessage, { type: "world" }>["world"];
const dashboardTestMask = { type: "seen", at_ms: 950, frame_id: "socket-frame", captured_at_ms: 950,
  frame: { width: 640, height: 360 }, shapes: [{ label: "cup", score: 0.77,
    mask: { at: [286, 145, 24, 39], cols: 1, rows: 1, bits: "gA==" } }],
} as unknown as ServerMessage;
const sampleLine = (index: number) => "단계 안내 " + index;
function socketInputs(index: number): ServerMessage[] {
  const plan = index === 0 ? null : testPlanAt(index);
  const decision = { type: "brain", event: { type: "decision", status: "valid", seq: index, at_ms: 950,
    action: plan?.goal ?? null, prediction: { observation: "식탁 위의 컵이 보여요.", reasoning: "컵 위치를 확인했어요", task_index: index === 0 ? -1 : 0 },
    fsm: plan ? { state: "left_cup", trigger: null, learned: false } : null, assist: "noonchi",
    world: { objects: [], person_visible: false, vlm_missing: 0, yolo_missing: 0 },
  } } as unknown as ServerMessage;
  const eye = { type: "eye", eye: { position: [5, 4], height_m: 1.2, yaw_deg: 180, pitch_deg: -8, tracking: "ok", at: "2026-11-01T00:00:00.000Z" } } as const;
  const say = { type: "say", at_ms: 951, text: sampleLine(index), id: "test-line-" + index } as const;
  return [{ type: "plan", plan }, decision, eye as unknown as ServerMessage, say as unknown as ServerMessage, dashboardTestMask];
}


const SPOT = new Map<string, { x: number; y: number; visible: boolean }>();
vi.mock("../../src/twin/use-anchors", () => ({
  useAnchors: (ids: string[]) => {
    for (const id of ids) if (!SPOT.has(id)) SPOT.set(id, { x: 500, y: 400, visible: true });
    return SPOT;
  },
}));

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.last = this; }
  push(m: ServerMessage) { this.onmessage?.({ data: JSON.stringify(m) }); }
  send() {}
  close() {}
}

const PHONE_URL = "http://192.168.0.7:8210/phone/";
const MOBILE_URL = "https://hub.example.ts.net/mobile/";
const device = (id: string, label: string, kind: DeviceView["kind"], twin: Record<string, unknown>): DeviceView => ({
  id, label, room: "living", roomLabel: "거실", twinType: "t", kind, matterDeviceType: "x", capabilities: [], sensors: [], twinAttrs: {},
  state: { id, online: true, twin, matter: {}, updatedAt: "t" },
});
const DEVICES = [device("lamp", "플로어 스탠드", "light", { power: "on" }), device("lock", "현관 도어록", "lock", { locked: true })];

/** 구운 3D가 없는 집(id "h"): 트윈 칸 지도 자리는 iframe 트윈(시험에서는 첫 그림을 그리지 않는다)과 확인 목록 말풍선이다. eye는 폰 서버가 켜졌는가, twin은 트윈이 있는 집인가. */
function stubServer(eye: boolean, twin = true, replays?: {id: string; home: string; title: string; film: string}[]) {
  const health: HealthView = {
    ok: true, devices: 2, hub: "memory", transport: null, provider: "openai", model: "m", twin, eye,
    home: { id: "h", name: "우리 집" }, phone_urls: [PHONE_URL], brain: true, mode: "test",
    ready: { ok: false, inference_mode: "openai", vlm: { base_url: "", model: "", key: false, reachable: false }, llm: { base_url: "", model: "", key: false, reachable: false },
      agent: { provider: "openai", base_url: "", model: "", key: false, reachable: false }, db: false },
  };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => (
    path === "/api/health" ? Response.json(health) : path === "/api/devices" ? Response.json(DEVICES)
      : path === "/api/replays" && replays ? Response.json({replays})
      : path === "/api/setup" ? Response.json({ ok: true, done: false, mobile_urls: [MOBILE_URL] }) : new Response("{}", { status: 404 }))));
  return health;
}

const moment = (n: number) => socketInputs(n);
const statusCells = (label: string) => within(screen.getByRole("rowheader", { name: label }).closest("tr")!).getAllByRole("cell");
const called = (path: string) => vi.mocked(fetch).mock.calls.some((c) => c[0] === path);
const phonePane = () => screen.getByRole("region", { name: "폰 카메라" });

/** 대시보드를 그리고 health·소켓이 붙을 때까지 기다린 뒤 연결을 연다. */
async function mount(eye: boolean) {
  stubServer(eye);
  const view = render(<Dashboard />);
  await waitFor(() => expect(FakeSocket.last).not.toBeNull());
  await waitFor(() => expect(called("/api/health")).toBe(true));
  await act(async () => { await Promise.resolve(); });
  act(() => FakeSocket.last!.onopen?.());
  return view;
}
const send = (ms: ServerMessage[]) => act(() => { for (const m of ms) FakeSocket.last!.push(m); });

describe("대시보드 자료 연결", () => {
  let rect: MockInstance;
  beforeEach(() => {
    SPOT.clear();
    FakeSocket.last = null;
    vi.stubGlobal("WebSocket", FakeSocket);
    // 영상 칸 크기를 알아야 YOLO 상자를 놓는다(jsdom은 0을 준다)
    rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { x: 0, y: 0, left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080, toJSON: () => ({}) } as DOMRect,
    );
  });
  afterEach(() => {
    rect.mockRestore();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("기본 화면은 설치된 같은 집 기록만 열고 재생 화면에서 실시간으로 돌아온다", async () => {
    const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
    stubServer(false, true, [{id:"09-7", home:"h", title:"09-7", film}, {id:"08-6", home:"other", title:"08-6", film}]);
    const live = render(<Dashboard />);
    await screen.findByTitle("3D 집 트윈");
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    const link = await screen.findByRole("link", {name:"09-7 재생"});
    expect(screen.getByRole("dialog", {name:"설정"})).toContainElement(link);
    expect(link).toHaveAttribute("href", `/?replay=09-7&film=${film}`);
    expect(screen.queryByRole("link", {name:"08-6 재생"})).toBeNull();
    live.unmount();
    history.replaceState(null, "", link.getAttribute("href")!);
    render(<Dashboard />);
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    expect(await screen.findByRole("link", {name:"실시간으로 돌아가기"})).toHaveAttribute("href", "/");
    expect(screen.queryByRole("link", {name:"09-7 재생"})).toBeNull();
  });

  it("수동 세션이 없는 라이브 대시보드는 소켓으로 받은 전체 장면을 표시하고 연결 해제 때 비운다", async () => {
    await mount(false);
    const card = screen.getByRole("region", {name:"Scene graph"});
    expect(card).toHaveTextContent("no scene");
    const event = {type:"observe" as const, frame_id:"camera-1", at_ms:100, captured_at_ms:90, yolo:null, vlm:"ok",
      scene:{observations:[], relations:[{subject:"cup_1", relation:"inside", object:"sink", place:"kitchen"}]}};
    send([{type:"brain",event}]);
    expect(card).toHaveTextContent("inside");
    send([{type:"brain",event:{...event, captured_at_ms:80,scene:{observations:[],relations:[]}}}]);
    expect(card).toHaveTextContent("inside");
    act(() => FakeSocket.last!.onclose?.());
    expect(card).toHaveTextContent("no scene");
  });

  it("설치된 재생이 없으면 재생 탐색을 숨긴다", async () => {
    stubServer(false, true, []);
    render(<Dashboard />);
    await waitFor(() => expect(called("/api/replays")).toBe(true));
    expect(screen.queryByRole("navigation", {name:"저장된 재생"})).toBeNull();
  });

  it("라이브 보정 eye만 POV를 열고 측정이 끊기면 좌표를 숨긴다", async () => {
    const health = stubServer(true);
    const ordinary = fetch;
    vi.stubGlobal("fetch", vi.fn(async (p: string) => {
      if (p === "/api/health") return Response.json({...health,home:{id:"mokryeon_180b",name:"한양목련"}});
      if (p === "/twin/bake/manifest.json") return new Response(null,{status:200});
      return ordinary(p);
    }));
    render(<Dashboard/>);
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    const toggle = await screen.findByRole("button",{name:"로봇 1인칭"});
    act(() => FakeSocket.last!.onopen?.());
    expect(toggle).toBeDisabled();
    const eye = {position:[3.1,4.2],height_m:1.3,yaw_deg:15,pitch_deg:-2,at:"t",tracking:"ok"} as const;
    send([{type:"eye",eye:{...eye,position:[3.1,4.2],estimated:true}}]);
    expect(toggle).toBeDisabled();
    send([{type:"eye",eye:{...eye,position:[3.1,4.2]}}]);
    fireEvent.click(toggle);
    const coords = screen.getByRole("group",{name:"로봇 좌표와 각도"});
    expect(coords).toHaveTextContent("X 3.10 m · Y 1.30 m · Z 4.20 m");
    expect(coords).toHaveTextContent("방향 15° · 기울기 -2°");
    vi.useFakeTimers();
    try {
      const at = (ms: number) => new Date(1730000000000 + ms).toISOString();
      send([{type:"eye",eye:{...eye,position:[3.1,4.2],tracking:"limited"}}]);
      expect(toggle).toBeDisabled();
      expect(screen.queryByRole("group",{name:"로봇 좌표와 각도"})).toBeNull();
      send([{type:"eye",eye:{...eye,at:at(0),position:[3.1,4.2],yaw_deg:350}}]);
      const angles = screen.getByRole("group",{name:"로봇 좌표와 각도"});
      expect(angles).toHaveTextContent("방향 350°");
      act(() => vi.advanceTimersByTime(250));
      send([{type:"eye",eye:{...eye,at:at(250),position:[3.5,4.2],yaw_deg:110}}]);
      expect(angles).toHaveTextContent("X 3.50 m");
      expect(angles).toHaveTextContent("방향 350°");
      act(() => vi.advanceTimersByTime(250));
      const yaw = Number(/방향 (\d+)°/.exec(angles.textContent!)![1]);
      expect(yaw).toBeGreaterThanOrEqual(18);
      expect(yaw).toBeLessThanOrEqual(20);
      send([{type:"eye",eye:{...eye,at:at(125),position:[9,9],yaw_deg:90}}]);
      expect(angles).toHaveTextContent("X 3.50 m");
      act(() => vi.advanceTimersByTime(751));
      expect(toggle).toBeDisabled();
      expect(screen.queryByRole("group",{name:"로봇 좌표와 각도"})).toBeNull();
      send([{type:"eye",eye:{...eye,at:at(1500),position:[1,2],yaw_deg:190}}]);
      expect(screen.getByRole("group",{name:"로봇 좌표와 각도"})).toHaveTextContent("방향 190°");
      send([{type:"eye",eye:{...eye,at:at(1510),position:[1,2],tracking:"limited"}}]);
      send([{type:"eye",eye:{...eye,at:at(1500),position:[1,2],yaw_deg:190}}]);
      expect(toggle).toBeDisabled();
      send([{type:"eye",eye:{...eye,at:at(1520),position:[1,2],yaw_deg:70}}]);
      expect(screen.getByRole("group",{name:"로봇 좌표와 각도"})).toHaveTextContent("방향 70°");
    } finally {
      vi.useRealTimers();
    }
  });

  it("미설정 허브는 health보다 먼저 폰 홈 QR을 보여 준다", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => (
      path === "/api/setup" ? Response.json({ ok: true, done: false, mobile_urls: [MOBILE_URL] }) : new Response("{}", { status: 503 })
    )));
    render(<Dashboard />);
    expect(await screen.findByRole("img", { name: "폰 연결 QR" })).toBeInTheDocument();
    expect(phonePane()).toHaveTextContent(MOBILE_URL);
    expect(phonePane()).toHaveTextContent("NOONCHI 앱으로 스캔해 서버에 연결하세요");
  });

  it("기본 대시보드는 실제 계획과 Trace를 세 칸에 받아 집을 다시 열면 이전 줄을 지운다", async () => {
    await mount(false);
    const tracePlan = testPlanAt(2);
    const hello = { type: "hello", devices: 0, provider: null, hub: "memory", home: "h", trace_epoch: "dashboard-socket" } as const;
    const trace = { type: "trace", epoch: "dashboard-socket", rows: [{ id: "dashboard-socket:one", activity_id: "cup", rev: 1, kind: "EXECUTION", name: "집기 안내", input: "컵", output: "시연자 수행 대기", started_ms: 250, ended_ms: null, state: "pending", refs: { plan_id: tracePlan.id, step_id: tracePlan.steps[1]!.id } }] } as const;
    send([hello, { type: "plan", plan: tracePlan }, trace as unknown as ServerMessage]);
    expect(screen.getByRole("group", {name:"Digital Twin"})).toContainElement(screen.getByRole("group", {name:"Vision"}));
    expect(screen.getByRole("complementary")).toContainElement(screen.getByRole("group", {name:"Agent Trace"}));
    const active = [...moment(2)].reverse().find(m => m.type === "plan");
    expect(active?.type).toBe("plan");
    if (active?.type !== "plan" || !active.plan) throw new Error("컵 집기 계획이 있어야 한다");
    const step = active.plan.steps.find(p => p.status === "active")!;
    const objectId = step.target?.objectId ?? "cup";
    const refs = { plan_id: active.plan.id, object_id: objectId };
    const rows = [
      { id: "house:b", activity_id: "house:work", rev: 1, kind: "EXECUTION", name: "집기 안내", input: "컵 · 식탁",
        output: "시연자 수행 대기", started_ms: 250, ended_ms: null, state: "pending", refs: { ...refs, step_id: step.id } },
    ] as const;
    const hello = { type: "hello", devices: 0, provider: null, hub: "memory", home: "h", trace_epoch: "house" } as const;
    send([hello, active, { type: "trace", epoch: "house", rows: [...rows] }]);
    expect(screen.getByRole("group", { name: "Agent Trace" })).toHaveTextContent("시연자 수행 대기");
    expect(screen.queryByRole("link", { name: "집 전체" })).toBeNull();
    send([{ ...hello, trace_epoch: "house:reopened" }, { type: "trace", epoch: "house", rows: [...rows] }]);
    expect(screen.getByRole("group", { name: "Agent Trace" })).not.toHaveTextContent("시연자 수행 대기");
  });

  // 의견 4: 「집 전체」 단추와 overview 화면을 없앴다. 옛 주소로 열어도 기본 세 칸 배치다
  it("?view=overview로 열어도 기본 세 칸 배치이고 「집 전체」 링크·마스코트·메시지 상자가 없다", async () => {
    history.replaceState(null, "", "/?view=overview");
    await mount(false);
    send(moment(2));
    expect(screen.getByRole("group", {name:"Digital Twin"})).toContainElement(screen.getByRole("group", {name:"Vision"}));
    expect(screen.queryByRole("link", { name: "집 전체" })).toBeNull();
    expect(screen.queryByRole("region", { name: "마스코트" })).toBeNull();
    expect(document.querySelector("[data-talk], [data-timeline-card], [data-mode-text]")).toBeNull();
    expect(document.querySelector("main")).toHaveAttribute("data-step", "2");
  });

  it("대시보드에서 Ctrl+1을 누르면 설정 창(허브 상태·폰 연결 QR)이 열린다", async () => {
    await mount(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "설정" });
    expect(within(dialog).getByRole("list", { name: "허브 상태" })).toBeInTheDocument();
  });

  it("다시 연결되면(hello) health를 다시 받는다(서버를 다른 설정으로 다시 띄운 때). 트윈 칸에는 날짜·시간 칩이 없다", async () => {
    stubServer(false);
    render(<Dashboard />);
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const healths = () => vi.mocked(fetch).mock.calls.filter((c) => c[0] === "/api/health").length;
    await waitFor(() => expect(healths()).toBeGreaterThan(0));
    const before = healths();
    act(() => FakeSocket.last!.onopen?.());
    send([{ type: "hello", devices: 2, provider: null, hub: "memory", home: "h" }]);
    await waitFor(() => expect(healths()).toBe(before + 1));
    expect(document.querySelector("[data-clock]")).toBeNull();
  });

  it("폰 서버가 꺼져 있으면(health.eye false) 대시보드 폰 칸은 연결 QR이다", async () => {
    await mount(false);
    send(moment(2));
    await waitFor(() => expect(screen.getByRole("img", { name: "폰 연결 QR" })).toBeInTheDocument());
    expect(phonePane().querySelector("canvas[data-masks], [data-detection-label]")).toBeNull();
  });

  it("폰 서버가 켜져 있어도 첫 장 전에는 QR이고 마스크가 없다. 영상에 첫 장이 오면 QR이 없어지고 컵 마스크와 이름표가 보인다", async () => {
    await mount(true);
    send(moment(2));
    await waitFor(() => expect(screen.getByRole("img", { name: "폰 연결 QR" })).toBeInTheDocument());
    expect(phonePane().querySelector("canvas[data-masks], [data-detection-label]")).toBeNull();
    fireEvent.load(phonePane().querySelector<HTMLImageElement>("[data-eye-video] img")!);
    await waitFor(() => expect(screen.queryByRole("img", { name: "폰 연결 QR" })).toBeNull());
    // 물체 모양(seen)은 600ms 넘게 안 오면 지운다: 새 seen이 오면 마스크 canvas와 컵 이름표가 보인다. 네모 상자는 없다
    send(moment(2));
    expect(phonePane().querySelector("canvas[data-masks]")).not.toBeNull();
    expect([...phonePane().querySelectorAll("[data-detection-label]")].map((t) => t.textContent)).toEqual(["컵"]);
    expect(phonePane().querySelector('[data-detection], [data-slot="bounding-box"]')).toBeNull();
  });

  it("사람 사실이 들어와도 Vision 하단에 장소·자세·행동 칩을 표시하지 않는다", async () => {
    await mount(true);
    const world = dashboardTestWorld();
    send([{ type: "world", world }]);
    expect(phonePane()).not.toHaveTextContent(/장소 ·|자세 ·|물체 ·|행동 ·/);
    expect(phonePane().querySelector("[data-keywords]")).toBeNull();
  });

  it("실제 폰 명령을 영상 위 고정 줄에 한 번만 띄우고, 해제하면 글만 지운다", async () => {
    await mount(true);
    send([{ type: "phone_command", text: "식탁으로 가 주세요" }]);
    const line = phonePane().querySelector<HTMLElement>("[data-phone-line]")!;
    expect(line).toHaveTextContent("식탁으로 가 주세요");
    // 영상 칸 안에는 한 번(시스템 상태 로봇 줄의 지금 단계 칩은 따로 있다)
    expect(within(phonePane()).getAllByText("식탁으로 가 주세요")).toHaveLength(1);
    expect(line.closest("[data-video]")).toBe(phonePane().querySelector("[data-video]"));
    send([{ type: "phone_command", text: null }]);
    expect(line).not.toHaveTextContent("식탁으로 가 주세요");
    expect(line).toBeInTheDocument();
  });

  it("설정의 허브 상태가 소켓 끊김과 재연결을 따르고 트윈에 연결 칩이 생기지 않는다", async () => {
    await mount(false);
    send(moment(2));
    fireEvent.keyDown(window, { key:"1", code:"Digit1", ctrlKey:true });
    const hub = within(await screen.findByRole("list", {name:"허브 상태"}));
    expect(hub.getByText("실시간 연결됨")).toBeVisible();
    const old = FakeSocket.last!;
    act(() => old.onclose?.());
    expect(hub.getByText("연결 끊김")).toBeVisible();
    expect(screen.queryByText("연결 끊김 · 다시 연결 중")).toBeNull();
    await waitFor(() => expect(FakeSocket.last).not.toBe(old), { timeout: 4000 });
    act(() => FakeSocket.last!.onopen?.());
    expect(hub.getByText("실시간 연결됨")).toBeVisible();
  });

  it("관찰 학습 메시지가 오면 명령이 없는 Vision 위 줄이 「관찰 학습 중」이고, 설정 창 「끝내기」는 POST /api/learning {on:false}를 보낸다", async () => {
    await mount(false);
    send([{ type: "learning", on: true }]);
    await waitFor(() => expect(document.querySelector("[data-phone-line]")).toHaveTextContent("관찰 학습 중"));
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "설정" });
    expect(within(dialog).getByText("켜짐")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "끝내기" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some((c) => c[0] === "/api/learning" && (c[1] as RequestInit | undefined)?.body === JSON.stringify({ on: false }))).toBe(true));
    // 상태는 서버 메시지로만 바뀐다
    expect(within(dialog).getByText("켜짐")).toBeInTheDocument();
    send([{ type: "learning", on: false }]);
    await waitFor(() => expect(within(dialog).getByText("꺼짐")).toBeInTheDocument());
  });

  it("오늘 날짜를 받으면 판단 비교 날 목록을 받고, 설정 창 「보기」는 고른 날부터 오늘까지 비교를 받아 창을 연다", async () => {
    await mount(false);
    const base = vi.mocked(fetch).getMockImplementation()!;
    const compare = { ok: true, days: ["2026-11-29"], changed_on: null, added: [], to: null,
      from: { day: "2026-11-29", at_ms: 1, first: "clear", rule: "cup_leave_clear", version: 3, since_day: "2026-11-28", outcome: null } };
    vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) =>
      (String(path).startsWith("/api/leave-compare") ? Response.json(compare) : base(path as string, init)));
    send([{ type: "day", day: { today: "2026-11-30", real_today: "2026-11-28", shift: 2, finish: true, closing: false } }]);
    await waitFor(() => expect(called("/api/leave-compare?to=2026-11-30")).toBe(true));
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "설정" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "보기" }));
    const box = await screen.findByRole("dialog", { name: "판단 비교" });
    expect(called("/api/leave-compare?from=2026-11-29&to=2026-11-30")).toBe(true);
    expect(within(box).getByText("11월 28일부터 쓴 FSM")).toBeTruthy();
  });

  describe("하루 마치기", () => {
    const DAY = { today: "2026-11-27", real_today: "2026-11-27", shift: 0, finish: true, closing: false };
    /** /api/day/finish 응답을 시험이 정할 때까지 붙잡는다. */
    function holdFinish(served: typeof DAY | null = null) {
      const base = vi.mocked(fetch).getMockImplementation()!;
      let answer: (r: Response) => void = () => {};
      const bodies: unknown[] = [];
      vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) => {
        if (path === "/api/day" && served) return Response.json({ ok: true, ...served });
        if (path !== "/api/day/finish") return base(path, init);
        bodies.push(JSON.parse(String(init?.body)));
        return new Promise<Response>((ok) => { answer = ok; });
      });
      return { bodies, answer: (status: number) => act(async () => { answer(new Response(JSON.stringify({ ok: false, error: "막힘" }), { status })); await Promise.resolve(); }) };
    }
    async function finishFromSettings() {
      fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
      const dialog = await screen.findByRole("dialog", { name: "설정" });
      fireEvent.click(within(dialog).getByRole("button", { name: "하루 마치기" }));
      fireEvent.click(within(await screen.findByRole("dialog", { name: "하루를 마칠까요?" })).getByRole("button", { name: "하루 마치기" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "설정" })).toBeNull());
    }

    it("확인하면 설정 창을 닫고 오늘 날짜로 부른다. 반성 전에 막히면(closing을 못 받은 409) 설정 창을 다시 열어 실패 줄을 보인다", async () => {
      await mount(false);
      send([{ type: "day", day: DAY }]);
      const finish = holdFinish();
      await finishFromSettings();
      expect(finish.bodies).toEqual([{ day: "2026-11-27" }]);
      await finish.answer(409);
      const dialog = await screen.findByRole("dialog", { name: "설정" });
      expect(within(dialog).getByText("11월 27일 (금) · 하루를 마치지 못했어요")).toBeInTheDocument();
    });

    it("오늘이 아니라고 막히면(409) 서버의 날짜(GET /api/day)를 다시 받아 날짜 줄을 고친다(켜 둔 채 자정이 지난 때)", async () => {
      await mount(false);
      send([{ type: "day", day: DAY }]);
      const finish = holdFinish({ ...DAY, today: "2026-11-28", real_today: "2026-11-28" });
      await finishFromSettings();
      await finish.answer(409);
      const dialog = await screen.findByRole("dialog", { name: "설정" });
      await waitFor(() => expect(within(dialog).getByText("11월 28일 (토) · 하루를 마치지 못했어요")).toBeInTheDocument());
    });

    it("반성 보기가 도는 동안(넘긴 뒤 재생 중) 설정 창의 날짜 줄은 누른 날 · 밤 반성 중이고 단추가 꺼진다", async () => {
      await mount(false);
      const failed = { ok: true, day: "2026-11-27", state: "failed", rejected: false, at_ms: 1, before: null, after: null, graph: { states: ["drinking"], edges: [] }, after_graph: null,
        chunks: [], did: [], candidates: [], dropped: [], checks: [], learned: [], skipped_to: null };
      const base = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) => (path === "/api/reflection/2026-11-27" ? Response.json(failed) : base(path as string, init)));
      send([{ type: "day", day: DAY }, { type: "day", day: { ...DAY, closing: true } }]);
      send([{ type: "day", day: { ...DAY, today: "2026-11-28", shift: 1 } }]);
      await waitFor(() => expect([...document.querySelectorAll("fieldset > legend")].map((e) => e.textContent)).toContain("FSM 바뀜"));
      fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
      const dialog = await screen.findByRole("dialog", { name: "설정" });
      expect(within(dialog).getByText("11월 27일 (금) · 밤 반성 중")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "하루 마치기" })).toBeDisabled();
    });

    it("반성이 시작된 뒤(closing을 받은 뒤) 실패하면 설정 창을 다시 열지 않는다", async () => {
      await mount(false);
      send([{ type: "day", day: DAY }]);
      const finish = holdFinish();
      await finishFromSettings();
      send([{ type: "day", day: { ...DAY, closing: true } }]);
      send([{ type: "day", day: DAY }]);
      await finish.answer(502);
      await act(async () => { await new Promise((ok) => setTimeout(ok, 20)); });
      expect(screen.queryByRole("dialog", { name: "설정" })).toBeNull();
    });
  });
});

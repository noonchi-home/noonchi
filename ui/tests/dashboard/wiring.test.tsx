// 대시보드가 서버 자료(/events·health)를 화면에 잇는다: 할 일 진행도·말풍선 카드·마스코트 방향·FSM 카드·대시보드 폰 칸 영상과 YOLO 상자·연결 끊김 칩.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { DeviceView, HealthView, ServerMessage } from "../../../src/contract/events.ts";
import { Dashboard } from "../../src/dashboard/Dashboard";
import { clockText } from "../../src/dashboard/clock";
import { planAt as testPlanAt } from "./fixtures";

const dashboardTestMask = { type: "seen", at_ms: 950, frame_id: "socket-frame", captured_at_ms: 950,
  frame: { width: 640, height: 360 }, shapes: [{ label: "cup", score: 0.77,
    mask: { at: [286, 145, 24, 39], cols: 1, rows: 1, bits: "gA==" } }],
} as unknown as ServerMessage;
const dashboardThoughtTexts = ["관찰 확인", "대상 확인", "단계 실행"];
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
  const thought: ServerMessage = { type: "thought", messages: dashboardThoughtTexts.slice(0, index === 0 ? 1 : 3).map((text, i) => ({ id: "test-thought-" + i, text, at_ms: 960 + i, decision: "test-decision" })) };
  return [{ type: "plan", plan }, decision, eye as unknown as ServerMessage, say as unknown as ServerMessage, dashboardTestMask, thought];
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
const device = (id: string, label: string, kind: DeviceView["kind"], twin: Record<string, unknown>): DeviceView => ({
  id, label, room: "living", roomLabel: "거실", twinType: "t", kind, matterDeviceType: "x", capabilities: [], sensors: [], twinAttrs: {},
  state: { id, online: true, twin, matter: {}, updatedAt: "t" },
});
const DEVICES = [device("lamp", "플로어 스탠드", "light", { power: "on" }), device("lock", "현관 도어록", "lock", { locked: true })];

/** 구운 3D가 없는 집(id "h"): 트윈 칸 지도 자리는 iframe 트윈(시험에서는 첫 그림을 그리지 않는다)과 확인 목록 말풍선이다. eye는 폰 서버가 켜졌는가, twin은 트윈이 있는 집인가. */
function stubServer(eye: boolean, twin = true) {
  const health: HealthView = {
    ok: true, devices: 2, hub: "memory", transport: null, provider: "openai", model: "m", twin, eye,
    home: { id: "h", name: "우리 집" }, phone_urls: [PHONE_URL], brain: true, mode: "test",
    ready: { ok: false, inference_mode: "mock", vlm: { base_url: "", model: "", key: false, reachable: false }, pam: { url: "", reachable: false, llm: null },
      agent: { provider: "openai", base_url: "", model: "", key: false, reachable: false }, db: false },
  };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => (
    path === "/api/health" ? Response.json(health) : path === "/api/devices" ? Response.json(DEVICES) : new Response("{}", { status: 404 }))));
  return health;
}

const moment = (n: number) => socketInputs(n);
const turnedOn: ServerMessage = {
  type: "agent", event: "action", sessionId: "phone",
  action: { tool: "turn_on", args: {}, ok: true, deviceId: "lamp", deviceLabel: "플로어 스탠드", reason: "켜 달라고 해서", at: "t" },
};
const unlockAsked: ServerMessage = {
  type: "agent", event: "reply", sessionId: "phone", message: "현관문 열어줘", reply: "폰에서 답해 주세요",
  actions: [{ tool: "unlock", args: {}, ok: false, needsConfirmation: true, deviceId: "lock", deviceLabel: "현관 도어록", reason: "열어 달라고 해서", at: "t" }],
  pendingConfirmations: [{ token: "k", deviceId: "lock", deviceLabel: "현관 도어록", command: { type: "unlock" }, reason: "문을 열어요", choices: [], expiresAt: "t" }],
};
const pending: ServerMessage = {
  type: "agent", event: "pending", sessionId: "phone",
  pending: { token: "k", deviceId: "lock", deviceLabel: "현관 도어록", command: { type: "unlock" }, reason: "문을 열어요", choices: [], expiresAt: "t" },
};

const called = (path: string) => vi.mocked(fetch).mock.calls.some((c) => c[0] === path);
const phonePane = () => screen.getByRole("region", { name: "폰 카메라" });
const thought = () => document.querySelector<HTMLElement>("[data-thought]")!;
/** 지금 생각의 칩 둘(이름표 칩 「본 것」·「그래서」는 빼고). */
const chipTexts = () => thought().querySelectorAll("[data-thought-chips] [data-slot=status]");
/** 생각 말풍선에 보이는 메시지 글(오래된 것부터). */
const messageTexts = () => [...thought().querySelectorAll("[data-thought-message]")].map((l) => l.textContent);
const sayLine = () => [...document.querySelectorAll<HTMLElement>("[data-say-line]")].find((p) => !p.hasAttribute("aria-hidden"))!;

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

  it("순간 2(컵 집기)를 받으면 진행도 2/4 · 컵 집기, 말풍선 카드 말, 마스코트는 트윈을 본다", async () => {
    await mount(false);
    send(moment(2));
    expect(document.querySelector("[data-progress]")).toHaveTextContent("2/4 · 컵 집기");
    expect(sayLine()).toHaveTextContent(sampleLine(2));
    expect(screen.getByRole("region", { name: "마스코트" })).toHaveAttribute("data-facing", "twin");
    expect(document.querySelector("main")).toHaveAttribute("data-step", "2");
  });

  it("지켜보기(순간 0)는 진행도가 없고 마스코트는 영상을 본다", async () => {
    await mount(false);
    send(moment(2));
    send(moment(0));
    expect(document.querySelector("[data-progress]")).toBeNull();
    expect(screen.getByRole("region", { name: "마스코트" })).toHaveAttribute("data-facing", "video");
    expect(sayLine()).toHaveTextContent(sampleLine(0));
  });

  it("판단 없이 반성 사건만 와도 생각 말풍선이 바뀐다: 새로 배운 규칙이면 「습관 · 새로 배움」", async () => {
    await mount(false);
    expect(thought()).toHaveAttribute("data-thought", "hidden");
    const rule = { state: "watching_tv", trigger: "사용자가 소파에 앉아 TV를 보기 시작한다.", action: "에어컨 켜기" };
    send([{ type: "brain", replay: true, event: { type: "reflection", at_ms: 5, day: "2026-11-13", ok: true, version: 3, applies_day: "2026-11-14", text: "반성 완료", learned: [rule], active: [rule], dropped: [] } }]);
    expect(thought()).toHaveAttribute("data-thought", "shown");
    expect([...chipTexts()].map((c) => c.textContent)).toEqual(["습관 · 새로 배움", "눈치 · 에어컨 켜기"]);
    expect(messageTexts()).toEqual(["사용자가 소파에 앉아 TV를 보기 시작한다", "새로 배운 습관이에요"]);
  });

  it("서버 판단이 행동을 고르면 생각 말풍선에 쌓인 메시지와 상태·판단 칩을 보이고, 대기 판단이 오면 메시지는 남고 칩이 없어진다", async () => {
    await mount(false);
    send(moment(2));
    expect(thought()).toHaveAttribute("data-thought", "shown");
    expect(messageTexts()).toEqual(dashboardThoughtTexts);
    expect([...chipTexts()].map((c) => c.textContent)).toEqual(["상태 · 컵을 두고 자리를 뜸", "눈치 · 컵 치우기"]);
    send(moment(0));
    expect(thought()).toHaveAttribute("data-thought", "shown");
    expect([...chipTexts()]).toEqual([]);
  });

  it("판단만 오고 메시지가 없으면 숨긴다. /events thought 메시지가 오면 아래에 쌓이고 최근 3개만 보인다. 원래 생각은 보이지 않는다", async () => {
    await mount(false);
    send(moment(2).filter((m) => m.type !== "thought"));
    expect(thought()).toHaveAttribute("data-thought", "hidden");
    const msg = (id: string, at: number, text: string) => ({ id, text, at_ms: at, decision: "pam-1" });
    send([{ type: "thought", messages: [msg("a", 1, "사람이 떠났어요"), msg("b", 2, "컵이 남아 있어요")] }]);
    expect(messageTexts()).toEqual(["사람이 떠났어요", "컵이 남아 있어요"]);
    send([{ type: "thought", messages: [msg("c", 3, "치우는 습관이 있어요"), msg("d", 4, "컵을 치울게요")] }]);
    await waitFor(() => expect(messageTexts()).toEqual(["컵이 남아 있어요", "치우는 습관이 있어요", "컵을 치울게요"]));
    expect(thought()).not.toHaveTextContent("사람이 자리를 비운 뒤에도 컵이 식탁에 남아 있어요.");
  });

  it("다시 연결되면(hello) health를 다시 받아 날짜·시간 칩이 새 서버 기록 시간대를 쓴다(서버를 다른 시간대로 다시 띄운 때)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const at = Date.UTC(2026, 10, 16, 16, 30, 0);
      vi.setSystemTime(at);
      const health = stubServer(false);
      health.tz_minutes = 540;
      render(<Dashboard />);
      await waitFor(() => expect(FakeSocket.last).not.toBeNull());
      await waitFor(() => expect(document.querySelector("[data-clock]")).toHaveTextContent(clockText(at, 540)));
      act(() => FakeSocket.last!.onopen?.());
      health.tz_minutes = 0;
      send([{ type: "hello", devices: 2, provider: null, hub: "memory", home: "h" }]);
      await waitFor(() => expect(document.querySelector("[data-clock]")).toHaveTextContent(clockText(at, 0)));
    } finally { vi.useRealTimers(); }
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
    expect([...phonePane().querySelectorAll("[data-detection-label]")].map((t) => t.textContent)).toEqual(["컵 0.77"]);
    expect(phonePane().querySelector('[data-detection], [data-slot="bounding-box"]')).toBeNull();
  });

  it("소켓이 닫히면 「연결 끊김 · 다시 연결 중」 칩이 생기고 다시 열리면 없어진다", async () => {
    await mount(false);
    send(moment(2));
    expect(screen.queryByText("연결 끊김 · 다시 연결 중")).toBeNull();
    const old = FakeSocket.last!;
    act(() => old.onclose?.());
    expect(screen.getByText("연결 끊김 · 다시 연결 중")).toBeInTheDocument();
    await waitFor(() => expect(FakeSocket.last).not.toBe(old), { timeout: 4000 });
    act(() => FakeSocket.last!.onopen?.());
    expect(screen.queryByText("연결 끊김 · 다시 연결 중")).toBeNull();
  });

  it("승인 대기 메시지와 「승인 대기」 확인 줄이 와도 화면에 「승인」 글이 없다: 승인 대기 기기는 말풍선도 없다", async () => {
    await mount(false);
    await waitFor(() => expect(called("/api/devices")).toBe(true));
    await act(async () => { await Promise.resolve(); });
    send([turnedOn, unlockAsked, pending, ...moment(2)]);
    await waitFor(() => expect(document.querySelector("[data-check=lamp]")).not.toBeNull());
    expect(document.querySelector("[data-check=lock]")).toBeNull();
    expect(document.body.textContent).not.toContain("승인");
    expect(document.querySelector('[aria-label*="승인"]')).toBeNull();
  });
});

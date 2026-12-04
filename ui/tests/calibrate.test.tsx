// 폰 보정 화면(/calibrate/, 시안 sketch-calibrate.html): 영상을 고르고 그 영상의 시작 자리를 넣은 뒤, 「시작」하면 재생하며
// 250ms마다 영상 시각을 서버(POST /api/phone/camera-track/<sha>)로 보낸다. 「멈춤」은 멈춘 시각을 한 번 보낸다.
// 「시작」과 막대 이동마다 새 기록(run)이다. 폰 칸은 연결·여기서 시작 상태, 기록 칸은 점 수와 마지막 기록 결과.
// 구간: 영상 아래 20초 칸을 골라 「여기서 시작」하면 3·2·1을 센 뒤 그 구간 시작(POST …/<sha>/start)으로 지금 폰 자세를 맞추고 그 20초만 재생·기록한다.
// 구간 끝에서 저절로 멈춘 뒤 다음 재생 전에는 옆 트윈이 폰 눈을 받지 않는다(「다음 구간 준비」).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraTrackPhone, CameraTrackPoint, CameraTrackRecord, CameraTrackReplay, CameraTrackStart, CameraTrackVideo } from "../../src/contract/camera-track.ts";
import type { CloidWay } from "../../src/layout/timed-walk.ts";
import { CalibrateApp } from "../src/setup/CalibrateApp";

// 옆 트윈: 집 이름이 있어 CalibrateTwin이 뜨고, /events 눈은 onEvent로 넣고, 엔진에 들어간 눈은 engine.setEye로 본다
const engine = { setEye: vi.fn() };
let onEvent: ((m: unknown) => void) | null = null;
vi.mock("../src/lib/use-health", () => ({ useHealth: () => ({ home: { id: "mokryeon_180b" } }) }));
// 걷기 길(장면에서 만드는 CloidWay): 걷기 길 영상 시험에서만 넣는다
let walkWay: CloidWay | null = null;
vi.mock("../src/setup/use-walk-way", () => ({ useWalkWay: () => walkWay }));
vi.mock("../src/lib/use-events", () => ({ useEvents: (h: (m: unknown) => void) => { onEvent = h; } }));
vi.mock("../src/twin", async (load) => {
  const real = await load<typeof import("../src/twin")>();
  return {
    ...real,
    useLayoutBox: () => ({ width: 800, height: 450 }),
    Twin3D: ({ onEngine }: { onEngine?: (e: unknown) => void }) => {
      useEffect(() => { onEngine?.(engine); }, [onEngine]);
      return null;
    },
  };
});
const eyeAt = (x: number) => ({ type: "eye", eye: { position: [x, 3.1], height_m: 1.2, yaw_deg: 120, pitch_deg: -10, tracking: "ok", at: "" } });

const A = "ab".repeat(32);
const B = "cd".repeat(32);
const VIDEOS: CameraTrackVideo[] = [
  { sha: A, title: "04 남은 컵 정리", start: { position: [10.77, 2.59], yaw_deg: 118 }, points: 3 },
  { sha: B, title: "티비꺼줌", start: null, points: 0 },
];

type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[];
let phone: CameraTrackPhone;
let saved: { position: [number, number]; yaw_deg: number } | null;
let answer: (body: { ms: number; run: string }) => CameraTrackRecord;
let startAnswer: (body: { ms: number }) => CameraTrackStart;
let trackPoints: CameraTrackPoint[];
let replay: CameraTrackReplay | undefined;
let t: number;

/** api()가 쓰는 것만 가진 답(본문을 바로 준다: 가짜 타이머와 얽히지 않게). */
const reply = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;

function stubVideo(video: HTMLVideoElement) {
  Object.defineProperty(video, "currentTime", { configurable: true, get: () => t, set: (v: number) => { t = v; } });
  Object.defineProperty(video, "duration", { configurable: true, get: () => 65 });
  fireEvent(video, new Event("loadedmetadata"));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  calls = [];
  phone = { connected: true, started: false };
  saved = null;
  t = 0;
  let points = 3;
  answer = () => ({ recorded: true, points: ++points });
  startAnswer = ({ ms }) => ({ started: true, start: { ms, position: [10.2, 3.1], yaw_deg: 121 } });
  trackPoints = [];
  replay = undefined;
  walkWay = null;
  engine.setEye.mockClear();
  onEvent = null;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ method, path, body });
    if (path === "/api/phone/camera-track" && method === "GET") return reply({ ok: true, videos: VIDEOS, phone });
    if (path === "/api/phone/start-pose" && method === "GET") return reply({ ok: true, start: saved && { ...saved, label: "식탁 옆", facing_label: "" } });
    if (path === "/api/phone/start-pose/preview") return reply({ ok: true, start: { ...body, label: "식탁 옆", facing_label: "" } });
    if (path === "/api/phone/start-pose" && method === "POST") {
      saved = { position: body!.position as [number, number], yaw_deg: body!.yaw_deg as number };
      return reply({ ok: true, start: { ...saved, label: "식탁 옆", facing_label: "" } });
    }
    if (path === `/api/phone/camera-track/${A}` && method === "POST") return reply({ ok: true, ...answer(body as { ms: number; run: string }) });
    if (path === `/api/phone/camera-track/${A}` && method === "GET") {
      return reply({ ok: true, track: trackPoints.length ? { version: 1, sha: A, home: "mokryeon_180b", points: trackPoints } : null, ...(replay ? { replay } : {}) });
    }
    if (path === `/api/phone/camera-track/${A}/start` && method === "POST") return reply({ ok: true, ...startAnswer(body as { ms: number }) });
    return reply({ ok: false }, 404);
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 비동기 fetch 답을 화면에 반영한다. */
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
const records = () => calls.filter((c) => c.method === "POST" && c.path === `/api/phone/camera-track/${A}`).map((c) => c.body as { ms: number; run: string });
const starts = () => calls.filter((c) => c.method === "POST" && c.path === `/api/phone/camera-track/${A}/start`).map((c) => c.body);
const tick = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); };

async function open() {
  const view = render(<CalibrateApp />);
  await settle();
  const video = view.container.querySelector("video")!;
  stubVideo(video);
  await settle();
  return { ...view, video };
}

describe("폰 보정 화면", () => {
  it("영상 목록(이름·점 수), 고른 영상과 그 시작 자리, 폰 상태를 보인다", async () => {
    const { video } = await open();
    const list = screen.getByRole("region", { name: "영상 목록" });
    expect(within(list).getByRole("button", { name: /04 남은 컵 정리/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(list).getByText("점 3")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /티비꺼줌/ })).toHaveAttribute("aria-pressed", "false");
    expect(video.getAttribute("src")).toBe(`/api/manual-learning/video/${A}.mp4`);
    expect(within(screen.getByRole("region", { name: "시작 자리" })).getByText("식탁 옆 · 118°")).toBeInTheDocument();
    const phoneBox = screen.getByRole("region", { name: "폰" });
    expect(within(phoneBox).getByText("연결됨")).toBeInTheDocument();
    expect(within(phoneBox).getByText("여기서 시작 전")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "기록" })).getByText("점 3")).toBeInTheDocument();
  });

  it("「이 영상 시작 자리 넣기」는 그 영상의 자리·방향을 시작 자리로 저장하고 「넣음」을 보인다", async () => {
    await open();
    const box = screen.getByRole("region", { name: "시작 자리" });
    expect(within(box).queryByText("넣음")).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "이 영상 시작 자리 넣기" }));
    await settle();
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/phone/start-pose")?.body).toEqual({ position: [10.77, 2.59], yaw_deg: 118 });
    expect(within(box).getByText("넣음")).toBeInTheDocument();
  });

  it("시작 자리가 없는 영상은 넣기 단추가 꺼진다", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: /티비꺼줌/ }));
    await settle();
    const box = screen.getByRole("region", { name: "시작 자리" });
    expect(within(box).getByText("시작 자리 없음")).toBeInTheDocument();
    expect(within(box).getByRole("button", { name: "이 영상 시작 자리 넣기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "여기서 시작" })).toBeDisabled();
  });

  it("「시작」이면 재생하며 250ms마다 영상 시각을 같은 기록으로 보내고, 「멈춤」은 멈춘 시각을 한 번 보낸 뒤 그친다", async () => {
    const { video } = await open();
    fireEvent.click(screen.getByRole("button", { name: "시작" }));
    expect(video.play).toHaveBeenCalled();
    t = 0.25; await tick(250);
    t = 0.5; await tick(250);
    t = 0.75; await tick(250);
    expect(records().map((r) => r.ms)).toEqual([250, 500, 750]);
    const run = records()[0]!.run;
    expect(run).toEqual(expect.any(String));
    expect(records().every((r) => r.run === run)).toBe(true);
    t = 0.8123;
    fireEvent.click(screen.getByRole("button", { name: "멈춤" }));
    await settle();
    expect(video.pause).toHaveBeenCalled();
    expect(records().at(-1)).toEqual({ ms: 812, run });
    const sent = records().length;
    await tick(1000);
    expect(records()).toHaveLength(sent);
    fireEvent.click(screen.getByRole("button", { name: "시작" }));
    t = 1.05; await tick(250);
    expect(records().at(-1)!.ms).toBe(1050);
    expect(records().at(-1)!.run).not.toBe(run);
  });

  it("막대를 옮기면 영상 시각이 바뀌고 그다음부터 새 기록이다", async () => {
    const { video } = await open();
    fireEvent.click(screen.getByRole("button", { name: "시작" }));
    t = 10; await tick(250);
    const before = records().at(-1)!.run;
    // 엄지는 크기를 잰 뒤에 보인다(thumbAlignment edge). jsdom은 크기를 재지 않아 visibility hidden 그대로라 hidden도 찾는다
    const slider = screen.getByRole("slider", { hidden: true });
    act(() => { slider.focus(); });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(video.currentTime).toBe(0);
    t = 0.25; await tick(250);
    expect(records().at(-1)!.ms).toBe(250);
    expect(records().at(-1)!.run).not.toBe(before);
  });

  it("기록 칸: 기록되면 「기록 중」과 늘어난 점 수, 시작 전이면 「여기서 시작 전」, 폰 눈이 없으면 「폰 눈 없음」", async () => {
    await open();
    const box = screen.getByRole("region", { name: "기록" });
    fireEvent.click(screen.getByRole("button", { name: "시작" }));
    t = 0.25; await tick(250);
    expect(within(box).getByText("기록 중")).toBeInTheDocument();
    expect(within(box).getByText("점 4")).toBeInTheDocument();
    answer = () => ({ recorded: false, points: 4, reason: "not_started" });
    t = 0.5; await tick(250);
    expect(within(box).getByText("여기서 시작 전")).toBeInTheDocument();
    answer = () => ({ recorded: false, points: 4, reason: "stale_eye" });
    t = 0.75; await tick(250);
    expect(within(box).getByText("폰 눈 없음")).toBeInTheDocument();
  });

  it("「여기서 시작」은 3·2·1을 센 뒤에야 고른 20초 구간의 시작을 서버에 보내고, 그때 그 시각부터 재생하며 기록한다(세는 동안 점 없음)", async () => {
    trackPoints = [{ ms: 20000, position: [10.3, 3.2], yaw_deg: 121.2, pitch_deg: -10, height_m: 1.2 }];
    const { video } = await open();
    t = 20; fireEvent(video, new Event("timeupdate")); await settle();
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await settle();
    expect(screen.getByRole("button", { name: "3" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "시작" })).toBeDisabled();
    await tick(1000);
    expect(screen.getByRole("button", { name: "2" })).toBeDisabled();
    await tick(1000);
    expect(screen.getByRole("button", { name: "1" })).toBeDisabled();
    await tick(999);
    expect(starts()).toEqual([]);
    expect(records()).toEqual([]);
    expect(video.play).not.toHaveBeenCalled();
    await tick(1);
    expect(starts()).toEqual([{ ms: 20000 }]);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(video.currentTime).toBe(20);
    expect(screen.getByRole("button", { name: "멈춤" })).toBeInTheDocument();
    t = 20.25; await tick(250);
    t = 20.5; await tick(250);
    expect(records().map((r) => r.ms)).toEqual([20250, 20500]);
    expect(records()[1]!.run).toBe(records()[0]!.run);
    // 멈추고 다음 구간: 새 기록
    t = 20.6;
    fireEvent.click(screen.getByRole("button", { name: "멈춤" }));
    await settle();
    const before = records().at(-1)!.run;
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await tick(3000);
    expect(starts()).toEqual([{ ms: 20000 }, { ms: 20000 }]);
    t = 20.85; await tick(250);
    expect(records().at(-1)!.ms).toBe(20850);
    expect(records().at(-1)!.run).not.toBe(before);
  });

  it("구간 시작을 못 하면(폰 자세 없음) 재생·기록하지 않고 기록 칸에 까닭을 보인다", async () => {
    const { video } = await open();
    startAnswer = ({ ms }) => ({ started: false, start: { ms, position: [10.2, 3.1], yaw_deg: 121 }, reason: "no_eye" });
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await tick(3000);
    expect(starts()).toEqual([{ ms: 0 }]);
    expect(video.play).not.toHaveBeenCalled();
    await tick(1000);
    expect(records()).toEqual([]);
    expect(within(screen.getByRole("region", { name: "기록" })).getByText("폰 눈 없음")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "여기서 시작" })).toBeEnabled();
  });

  it("시작 자리 칸: 고른 20초 구간이 둘째부터면 앞 구간 기록의 끝 점 시각·방향, 첫 구간이면 영상 시작 자리", async () => {
    trackPoints = [
      { ms: 19750, position: [10.4, 3.0], yaw_deg: 119.6, pitch_deg: -10, height_m: 1.2 },
      { ms: 20000, position: [10.3, 3.2], yaw_deg: 121.2, pitch_deg: -10, height_m: 1.2 },
    ];
    const { video } = await open();
    const box = screen.getByRole("region", { name: "시작 자리" });
    expect(within(box).getByText("식탁 옆 · 118°")).toBeInTheDocument();
    t = 20.1; fireEvent(video, new Event("timeupdate")); await settle();
    expect(within(box).getByText("0:20.0 · 식탁 옆 · 121°")).toBeInTheDocument();
    t = 19.9; fireEvent(video, new Event("timeupdate")); await settle();
    expect(within(box).getByText("식탁 옆 · 118°")).toBeInTheDocument();
    t = 1; fireEvent(video, new Event("timeupdate")); await settle();
    expect(within(box).getByText("식탁 옆 · 118°")).toBeInTheDocument();
  });

  it("영상 아래 20초 칸(65초 영상이면 4칸): 칸마다 시각·시작 자리·점 수, 앞 구간 기록이 없으면 「앞 구간 먼저」이고 「여기서 시작」이 꺼진다", async () => {
    trackPoints = [
      { ms: 19750, position: [10.4, 3.0], yaw_deg: 119.6, pitch_deg: -10, height_m: 1.2 },
      { ms: 20000, position: [10.3, 3.2], yaw_deg: 121.2, pitch_deg: -10, height_m: 1.2 },
    ];
    const { video } = await open();
    const cells = within(screen.getByRole("region", { name: "20초 구간" })).getAllByRole("button");
    expect(cells).toHaveLength(4);
    expect(within(cells[0]!).getByText("0:00–0:20")).toBeInTheDocument();
    expect(within(cells[0]!).getByText("식탁 옆 · 118°")).toBeInTheDocument();
    expect(within(cells[0]!).getByText("점 1")).toBeInTheDocument();
    expect(within(cells[1]!).getByText("0:20–0:40")).toBeInTheDocument();
    expect(within(cells[1]!).getByText("식탁 옆 · 121°")).toBeInTheDocument();
    expect(within(cells[2]!).getByText("앞 구간 먼저")).toBeInTheDocument();
    expect(within(cells[2]!).getByText("점 0")).toBeInTheDocument();
    expect(within(cells[3]!).getByText("1:00–1:05")).toBeInTheDocument();
    expect(cells[0]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(cells[2]!);
    await settle();
    expect(video.currentTime).toBe(40);
    expect(cells[2]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "여기서 시작" })).toBeDisabled();
    fireEvent.click(cells[1]!);
    await settle();
    expect(screen.getByRole("button", { name: "여기서 시작" })).toBeEnabled();
  });

  it("「여기서 시작」은 그 20초만 재생·기록하고, 구간 끝에서 멈춰 끝 시각을 한 번 보낸 뒤 다음 칸을 고른다", async () => {
    const { video } = await open();
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await tick(3000);
    expect(starts()).toEqual([{ ms: 0 }]);
    t = 10; await tick(250);
    expect(video.pause).not.toHaveBeenCalled();
    t = 20.03; await tick(250);
    expect(video.pause).toHaveBeenCalled();
    expect(video.currentTime).toBe(20);
    expect(records().at(-1)!.ms).toBe(20000);
    expect(screen.getByRole("button", { name: "여기서 시작" })).toBeInTheDocument();
    const cells = within(screen.getByRole("region", { name: "20초 구간" })).getAllByRole("button");
    expect(cells[1]).toHaveAttribute("aria-pressed", "true");
    const sent = records().length;
    await tick(1000);
    expect(records()).toHaveLength(sent);
  });

  it("구간 끝에서 저절로 멈춘 뒤 다음 「여기서 시작」의 재생 전까지 트윈은 폰 눈을 받지 않고(「다음 구간 준비」), 서버에 점도 보내지 않으며, 재생이 시작되면 다시 받는다", async () => {
    trackPoints = [{ ms: 20000, position: [10.3, 3.2], yaw_deg: 121.2, pitch_deg: -10, height_m: 1.2 }];
    await open();
    const twin = screen.getByRole("region", { name: "실시간 트윈" });
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await tick(3000);
    act(() => { onEvent!(eyeAt(10.2)); });
    expect(engine.setEye).toHaveBeenLastCalledWith(eyeAt(10.2).eye);
    expect(within(twin).queryByText("다음 구간 준비")).toBeNull();
    t = 20.03; await tick(250);
    expect(within(twin).getByText("다음 구간 준비")).toBeInTheDocument();
    const sent = records().length;
    const calls = engine.setEye.mock.calls.length;
    // 다음 출발 자리로 걸어가는 동안의 눈, 3·2·1 세는 동안의 눈
    act(() => { onEvent!(eyeAt(8.0)); });
    fireEvent.click(screen.getByRole("button", { name: "여기서 시작" }));
    await tick(2000);
    act(() => { onEvent!(eyeAt(8.5)); });
    expect(engine.setEye.mock.calls.slice(calls)).toEqual([]);
    expect(records()).toHaveLength(sent);
    // 재생 시작: 다시 받는다
    await tick(1000);
    expect(starts()).toEqual([{ ms: 0 }, { ms: 20000 }]);
    expect(within(twin).queryByText("다음 구간 준비")).toBeNull();
    act(() => { onEvent!(eyeAt(10.4)); });
    expect(engine.setEye).toHaveBeenLastCalledWith(eyeAt(10.4).eye);
  });

  it("걷기 길 영상(track video)이면 트윈 눈 자리는 지금 영상 시각의 걷기 길 자리(방향 · 숙임 · 높이는 폰 눈)이고, 칸 시작 자리도 걷기 길 자리다", async () => {
    walkWay = { place: (target) => (target === "table" ? { stop: [14.77, 2.59], look: [14.77, 0] } : null), route: () => null };
    replay = { use: "video", walks: [{ fromMs: 30000, toMs: 35000, to: "table" }] };
    trackPoints = [{ ms: 39750, position: [10.3, 3.2], yaw_deg: 121, pitch_deg: -10, height_m: 1.2 }];
    const { video } = await open();
    const lastEye = () => engine.setEye.mock.calls.at(-1)![0] as { position: [number, number]; yaw_deg: number };
    // 영상 처음: 폰이 어디 있든 눈 자리는 영상 시작 자리, 방향은 폰 눈
    act(() => { onEvent!(eyeAt(9.0)); });
    expect(lastEye()).toEqual({ ...eyeAt(9.0).eye, position: [10.77, 2.59] });
    // 32.5초: 식탁 앞자리로 걷는 가운데
    t = 32.5; fireEvent(video, new Event("timeupdate")); await settle();
    expect(lastEye().position[0]).toBeCloseTo(12.77, 6);
    expect(lastEye().position[1]).toBeCloseTo(2.59, 6);
    expect(lastEye().yaw_deg).toBe(120);
    // 40초 칸의 시작 자리: 방향은 앞 칸 끝 점(121°), 자리는 걷기 길(식탁 앞) — 이름도 그 자리로 묻는다
    const asked = calls.filter((c) => c.path === "/api/phone/start-pose/preview").map((c) => c.body);
    expect(asked).toContainEqual({ position: [14.77, 2.59], yaw_deg: 121 });
    expect(asked).not.toContainEqual({ position: [10.3, 3.2], yaw_deg: 121 });
  });

  it("걷기 길이 아닌 영상(설정 없음 · pose · yaw)이면 트윈 눈은 폰 눈 그대로다", async () => {
    walkWay = { place: () => ({ stop: [14.77, 2.59], look: [14.77, 0] }), route: () => null };
    replay = { use: "yaw", walks: [] };
    await open();
    act(() => { onEvent!(eyeAt(9.0)); });
    expect(engine.setEye).toHaveBeenLastCalledWith(eyeAt(9.0).eye);
  });

  it("폰 상태는 1초마다 다시 읽는다", async () => {
    await open();
    const box = screen.getByRole("region", { name: "폰" });
    phone = { connected: false, started: false };
    await tick(1000);
    expect(within(box).getByText("연결 안 됨")).toBeInTheDocument();
    phone = { connected: true, started: true };
    await tick(1000);
    expect(within(box).getByText("여기서 시작 완료")).toBeInTheDocument();
  });
});

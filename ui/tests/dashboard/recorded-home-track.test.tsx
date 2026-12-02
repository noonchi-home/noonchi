// 녹화 재생 트윈(RecordedHome)이 지금 영상의 카메라 길(GET /api/phone/camera-track/<sha>)을 받아,
// 그 영상 시각의 길 자세를 엔진 눈(setEye)에 넣는다. 길이 없으면(404) 지금처럼 시작 자리 자동 걷기.
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { EyeEvent } from "../../../src/contract/events.ts";
import type { CameraTrack } from "../../../src/contract/camera-track.ts";
import { CLOID, type CloidWay } from "../../src/dashboard/cloid-walk";
import type { SessionController } from "../../src/dashboard/ManualSessionPane";
import { RecordedHome, type RecordedLayout } from "../../src/dashboard/RecordedHome";
import { TwinEngine } from "../../src/twin/3d/engine";
import type { MapCamera } from "../../src/twin/3d/view";
import { CAM, HOME } from "./cup-run";

const SHA = "ef".repeat(32);
const TRACK: CameraTrack = {
  version: 1, sha: SHA, home: "mokryeon_180b", points: [
    { ms: 1000, position: [10, 2], yaw_deg: 100, pitch_deg: -10, height_m: 1.2 },
    { ms: 2000, position: [11, 4], yaw_deg: 120, pitch_deg: -20, height_m: 1.4 },
  ],
};
const SIZE = { width: 800, height: 600 };

function fakeEngine() {
  let cur: MapCamera = { cx: 0, cy: 0, scale: 1 };
  return {
    states: { getState: vi.fn(() => ({})), getAttrs: vi.fn(() => null), setState: vi.fn() },
    requestRender: vi.fn(), resize: vi.fn(), dispose: vi.fn(), setArchiveTime: vi.fn(),
    setEye: vi.fn((_eye: EyeEvent | null) => {}),
    setView: vi.fn((c: MapCamera) => { cur = { ...c }; }),
    current: () => ({ ...cur }),
    anchor: vi.fn(() => null),
    onView: vi.fn(() => () => {}),
  };
}

const way: CloidWay = { place: () => null, route: () => null };
const layout: RecordedLayout = {
  home: "mokryeon_180b", index: HOME, zones: [], projection: CAM, tableId: null, sinkId: null, tvId: null, baked: true, way,
};
const session = (seconds: number, exportTime?: number) => ({
  latest: { home: "mokryeon_180b" }, space: null, playing: false, exportTime, through: [], clipStartMs: 0,
  point: { playback: { url: `/api/manual-learning/video/${SHA}.mp4`, seconds } },
}) as unknown as SessionController;

describe("녹화 재생 트윈의 카메라 길", () => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  let engine: ReturnType<typeof fakeEngine>;
  let load: MockInstance<typeof TwinEngine.load>;
  let hasTrack = true;

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => SIZE.width });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => SIZE.height });
    hasTrack = true;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path === "/api/phone/start-pose") return Response.json({ ok: true, start: { position: [9, 9], yaw_deg: 90 } });
      if (path === `/api/phone/camera-track/${SHA}` && hasTrack) return Response.json({ ok: true, track: TRACK });
      return Response.json({ ok: false }, { status: 404 });
    }));
    engine = fakeEngine();
    load = vi.spyOn(TwinEngine, "load").mockImplementation(async () => engine as unknown as TwinEngine);
  });
  afterEach(() => {
    load.mockRestore();
    vi.unstubAllGlobals();
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  });

  const lastEye = () => engine.setEye.mock.calls.at(-1)?.[0] ?? null;

  it("재생 자리 1.5초면 길의 1.5초 자세를 클로이드 눈으로 쓴다(시작 자리 자동 걷기보다 먼저)", async () => {
    render(<RecordedHome session={session(1.5)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.5));
    const eye = lastEye()!;
    expect(eye.position[1]).toBeCloseTo(3);
    expect(eye.yaw_deg).toBeCloseTo(110);
    expect(eye.pitch_deg).toBeCloseTo(-15);
    expect(eye.height_m).toBeCloseTo(1.3);
  });

  it("영상 내보내기는 내보내기 영상 시각(1.75초)의 길 자세를 쓴다", async () => {
    render(<RecordedHome session={session(1.5, 1750)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.75));
    expect(lastEye()!.position[1]).toBeCloseTo(3.5);
  });

  it("길이 있으면 트윈 보기는 길 전체 범위로 고정돼, 길 자세가 움직이고 돌아도 setView가 바뀌지 않는다", async () => {
    const spaced = (ms: number) => ({ ...session(ms / 1000, ms), space: { focus: [], entities: [], camera: null, power: null } }) as unknown as SessionController;
    const view = render(<RecordedHome session={spaced(1000)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10));
    const first = engine.setView.mock.calls.at(-1)?.[0];
    expect(first).toBeDefined();
    view.rerender(<RecordedHome session={spaced(2000)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(11));
    expect(engine.setView.mock.calls.at(-1)?.[0]).toEqual(first);
  });

  it("그 영상의 길이 없으면(404) 지금처럼 시작 자리에 선다", async () => {
    hasTrack = false;
    render(<RecordedHome session={session(1.5)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position).toEqual([9, 9]));
    expect(lastEye()).toMatchObject({ yaw_deg: 90, height_m: CLOID.height_m });
  });
});

// 녹화 재생 트윈(RecordedHome)이 지금 영상의 카메라 길(GET /api/phone/camera-track/<sha>)을 받아,
// 그 영상 시각의 길 자세를 엔진 눈(setEye)에 넣는다. 길이 없으면(404) 지금처럼 시작 자리 자동 걷기.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { STEP_LABEL } from "../../../src/act/labels";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { EyeEvent } from "../../../src/contract/events.ts";
import type { CameraTrack } from "../../../src/contract/camera-track.ts";
import { CLOID, type CloidWay } from "../../src/dashboard/cloid-walk";
import type { SessionController } from "../../src/dashboard/ManualSessionPane";
import { RecordedHome, type RecordedLayout } from "../../src/dashboard/RecordedHome";
import { TwinEngine } from "../../src/twin/3d/engine";
import type { MapCamera } from "../../src/twin/3d/view";
import { DashboardScreen } from "../../src/dashboard/DashboardScreen";
import { screenAt } from "./fixtures";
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
    setResident: vi.fn(), setActivitySeat: vi.fn(), prepareResident: vi.fn(),
    contactPoints: vi.fn(() => []),
    setEye: vi.fn((_eye: EyeEvent | null) => {}),
    setFirstPersonPose: vi.fn(),
    setView: vi.fn((c: MapCamera) => { cur = { ...c }; }),
    current: () => ({ ...cur }),
    find: vi.fn(() => null),
    anchor: vi.fn(() => null),
    onView: vi.fn(() => () => {}),
  };
}

const way: CloidWay = { place: () => null, route: () => null };
const layout: RecordedLayout = {
  home: "mokryeon_180b", index: HOME, zones: [], projection: CAM, tableId: null, sinkId: null, tvId: null, baked: true, way,
};
const session = (seconds: number, exportTime?: number) => ({
  latest: { home: "mokryeon_180b" }, space: null, playing: false, seekKey: null, exportTime, through: [], points: [], clipStartMs: 0,
  point: { key: "delivery-15", playback: { url: `/api/manual-learning/video/${SHA}.mp4`, seconds } },
}) as unknown as SessionController;

function dashboardWithRecording(manual: SessionController) {
  return <DashboardScreen {...screenAt(0, {map: <RecordedHome session={manual} layout={layout}/>, mapProvidesSettings:true})}/>;
}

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
    history.replaceState(null, "", "/");
    load.mockRestore();
    vi.unstubAllGlobals();
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  });

  const lastEye = () => engine.setEye.mock.calls.at(-1)?.[0] ?? null;

  it.each(["09-7", "09-7-learned"])("%s는 3인칭으로 열리고 등록 위치의 1인칭으로 왕복한다", async take => {
    const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
    history.replaceState(null, "", `/?replay=${take}&film=${film}`);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path === `/api/replays/${take}/api/phone/camera-track/${film}`
      ? Response.json({track: {...TRACK, sha: film}, replay: {use:"video", start:[10.8, 2.7], startYaw:117, walks:[]}})
      : new Response(null, {status: 404})));
    const manual = session(1.5);
    manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
    manual.phoneCommand = "식탁 앞으로 이동해 주세요";
    manual.space = {focus:[], camera:null, power:null, source:film, entities:[
      {id:"tv", label:"TV 켜짐", spot:{object:"tv"}}, {id:"cup", label:"식탁 · 빈 컵", spot:{object:"table"}},
      {id:"resident", label:"TV 시청 중", spot:{zone:"sofa_watch"}},
    ]};
    render(dashboardWithRecording(manual));
    expect(screen.queryByRole("button", {name:"트윈 제어"})).toBeNull();
    const floor = await screen.findByRole("region", {name:"집 평면도"});
    expect(screen.queryByRole("group", {name:"기록된 상황"})).toBeNull();
    expect(screen.queryByRole("group", {name:"영상 재생 제어"})).toBeNull();
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    expect(screen.getByRole("group", {name:"영상 재생 제어"})).toBeVisible();
    const toggle = await screen.findByRole("button", {name:"로봇 1인칭"});
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute("aria-pressed","false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed","true"));
    await waitFor(() => expect(engine.setFirstPersonPose).toHaveBeenCalledWith(expect.objectContaining({yaw_deg:expect.any(Number)})));
    expect(floor).toHaveAttribute("aria-label", "로봇 1인칭");
    expect(screen.getByRole("img", {name:/도면 위 로봇 위치와 방향/})).toBeVisible();
    const facts = screen.getByRole("group", {name:"기록된 상황"});
    for (const text of ["식탁 앞으로 이동해 주세요", "식탁 · 빈 컵", "TV 켜짐", "TV 시청 중"]) expect(facts).toHaveTextContent(text);
    fireEvent.click(toggle);
    expect(floor).toHaveAttribute("aria-label", "집 평면도");
    expect(facts).toHaveTextContent("식탁 앞으로 이동해 주세요");
    fireEvent.keyDown(toggle, {key:"Escape"});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", {name:"로봇 1인칭"})).toBeNull();
  });

  it("09-7 POV and its locator follow source-film heading when seeking and rewinding", async () => {
    const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
    history.replaceState(null, "", "/?replay=09-7&film=" + film);
    const points = [0, 250, 500].map((ms, i) => ({
      ms, position: [10, 2], yaw_deg: i ? 110 : 350, pitch_deg: -10, height_m: 1.4,
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      track: { ...TRACK, sha: film, points }, replay: { use:"video", start:[10.8,2.7], walks:[] },
    })));
    const at = (ms: number) => {
      const manual = session(ms / 1000);
      manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
      return dashboardWithRecording(manual);
    };
    const view = render(at(101000));
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    const toggle = await screen.findByRole("button", {name:"로봇 1인칭"});
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    const angle = await screen.findByRole("group", {name:"로봇 좌표와 각도"});
    await waitFor(() => expect(angle).toHaveTextContent("방향 51°"));
    const expected = expect.objectContaining({yaw_deg:expect.closeTo(50.79, 2)});
    expect(engine.setFirstPersonPose).toHaveBeenLastCalledWith(expected);
    const map = screen.getByRole("img", {name:/도면 위 로봇 위치와 방향/});
    const arrow = () => map.querySelector("svg:last-child path")?.getAttribute("d");
    const firstArrow = arrow();
    expect(firstArrow).toBeTruthy();
    view.rerender(at(103000));
    await waitFor(() => expect(angle).toHaveTextContent("방향 29°"));
    expect(arrow()).not.toBe(firstArrow);
    view.rerender(at(101000));
    await waitFor(() => expect(engine.setFirstPersonPose).toHaveBeenLastCalledWith(expected));
    expect(arrow()).toBe(firstArrow);
    expect(angle).toHaveTextContent("방향 51°");
  });

  it("09-7은 원본 보정이 없으면 시작 자리나 격자로 로봇 위치를 만들지 않는다", async () => {
    const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
    history.replaceState(null, "", "/?replay=09-7&film=" + film);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => Response.json(path.endsWith("start-pose")
      ? {start:{position:[9,9], yaw_deg:90}} : {track: {...TRACK, sha: film, home: "other-home"}})));
    const manual = session(1.5);
    manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
    render(dashboardWithRecording(manual));
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    expect(await screen.findByText("로봇 위치 미확인")).toBeVisible();
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(lastEye()).toBeNull();
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
  });

  it("automatically follows the active robot and returns to the map after the action", async () => {
    const film = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
    history.replaceState(null, "", "/?replay=09-7-learned&film=" + film);
    const url = "/api/manual-learning/video/" + film + ".mp4";
    const point = (seconds: number, state: StoredNodeDelivery["robot_state"], label?: string) => ({
      key: "robot-" + seconds, seq: 1, atMs: seconds * 1000, playback: {url, seconds}, segment: "clip",
      delivery: {topic: "/robot/changes", issued_ms: seconds * 1000, robot_state: state,
        step: label ? {plan_id: "cup", number: 1, label} : null} as StoredNodeDelivery,
    });
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.endsWith(film)
      ? Response.json({track: {...TRACK, sha: film}, replay: {use:"video", start:[10.8, 2.7], startYaw:117,
        walks:[{fromMs:3000, toMs:4000, to:"table", path:[[9.3,2.7]]}]}})
      : new Response(null, {status: 404})));
    const at = (seconds: number) => {
      const manual = session(seconds);
      manual.point = {...manual.point, playback: {url, seconds}, segment: "clip"};
      manual.points = [point(1, "observe"), point(2, "run", STEP_LABEL.goTable),
        point(4, "run", STEP_LABEL.pickCup), point(5, "idle")];
      return dashboardWithRecording(manual);
    };
    const view = render(at(2.5));
    const map = await screen.findByRole("region", {name:"집 평면도"});
    await waitFor(() => expect(lastEye()).not.toBeNull());
    view.rerender(at(3.5));
    expect(map).toHaveAttribute("aria-label", "로봇 1인칭");
    view.rerender(at(4.5));
    expect(map).toHaveAttribute("aria-label", "로봇 1인칭");
    view.rerender(at(5));
    expect(map).toHaveAttribute("aria-label", "집 평면도");
    expect(engine.setFirstPersonPose).toHaveBeenLastCalledWith(null);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("보관 영상과 보정의 같은 스코프에서 원본 영상 시각·되감기·내보내기를 따른다", async () => {
    history.replaceState(null, "", "/?replay=09-7&film=" + SHA);
    const scope = "/api/replays/09-7";
    const paths: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      paths.push(path);
      return Response.json(path === scope + "/api/phone/camera-track/" + SHA ? {track: TRACK} : {});
    }));
    const video = document.createElement("video");
    const clip = "/api/manual-learning/video/" + SHA + ".mp4";
    let mediaUrl = new URL(scope + clip, location.href).href;
    Object.defineProperty(video, "currentSrc", {get: () => mediaUrl});
    Object.defineProperty(video, "readyState", {value: 4});
    video.currentTime = 1.8;
    const at = (ms?: number) => ({...session(1.1, ms), videoClock:{current:video}});
    const view = render(<RecordedHome session={at()} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.8));
    expect(paths).toContain(scope + "/api/phone/start-pose");
    video.currentTime = 1.2;
    fireEvent.seeking(video);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.2));
    mediaUrl = new URL("/api/replays/09-4" + clip, location.href).href;
    fireEvent.timeUpdate(video);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.1));
    view.rerender(<RecordedHome session={at(1750)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position[0]).toBeCloseTo(10.75));
  });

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

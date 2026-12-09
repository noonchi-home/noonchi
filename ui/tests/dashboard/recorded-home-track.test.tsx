import { visionPanelSize } from "../../src/dashboard/vision-panel";
// 녹화 재생 트윈(RecordedHome)이 지금 영상의 카메라 길(GET /api/phone/camera-track/<sha>)을 받아,
// 그 영상 시각의 길 자세를 엔진 눈(setEye)에 넣는다. 길이 없으면(404) 지금처럼 시작 자리 자동 걷기.
import { Group, Scene } from "three";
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
import { GroundRoutes } from "../../src/twin/3d/ground-route";
import type { MapCamera } from "../../src/twin/3d/view";
import { DashboardScreen } from "../../src/dashboard/DashboardScreen";
import { screenAt } from "./fixtures";
import { CAM, HOME, SINK, TABLE } from "./cup-run";
import { mapProjection, planToPixel } from "../../src/twin";
import { toScreen } from "../../src/dashboard/camera";
import { TAKE09_FILM } from "../../src/twin/3d/resident-replay";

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
  const scene = new Scene();
  const routes = new GroundRoutes(scene);
  const setCloidRoute: TwinEngine["setCloidRoute"] = points => {
    routes.set([{id:"cloid-route",tone:"route",arrow:true,points}]);
  };
  return {
    scene,
    setCloidRoute,
    states: { getState: vi.fn(() => ({})), getAttrs: vi.fn(() => null), setState: vi.fn(),
        setDisplayPower: vi.fn<TwinEngine["states"]["setDisplayPower"]>(() => false) },
    requestRender: vi.fn(), resize: vi.fn(), dispose: vi.fn(), setArchiveTime: vi.fn(),
    setResident: vi.fn(), setActivitySeat: vi.fn(), prepareResident: vi.fn(),
    contactPoints: vi.fn(() => []), setCupGrip: vi.fn(), setCupReplayTime: vi.fn(),
    setEye: vi.fn((_eye: EyeEvent | null) => {}),
    setFirstPersonPose: vi.fn(),
    setView: vi.fn((c: MapCamera) => { cur = { ...c }; }),
    current: () => ({ ...cur }),
    find: vi.fn<TwinEngine["find"]>(() => null),
    anchor: vi.fn<TwinEngine["anchor"]>(() => null),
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

  it.each(["09-7", "09-7-learned"])("%s는 3인칭을 유지하고 재생 제어와 기록을 표시한다", async take => {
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
    await waitFor(() => expect(lastEye()).not.toBeNull());
    expect(floor).toHaveAttribute("aria-label", "집 평면도");
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", {name:"로봇 1인칭"})).toBeNull();
    const facts = screen.getByRole("group", {name:"기록된 상황"});
    for (const text of ["식탁 앞으로 이동해 주세요", "식탁 · 빈 컵", "TV 켜짐", "TV 시청 중"]) expect(facts).toHaveTextContent(text);
    fireEvent.keyDown(screen.getByRole("dialog"), {key:"Escape"});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", {name:"로봇 1인칭"})).toBeNull();
  });

  it("09-7 robot gaze follows source-film heading when seeking and rewinding", async () => {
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
    await waitFor(() => expect(lastEye()?.yaw_deg).toBeCloseTo(50.79));
    view.rerender(at(103000));
    await waitFor(() => expect(lastEye()?.yaw_deg).toBeCloseTo(29, 0));
    view.rerender(at(101000));
    await waitFor(() => expect(lastEye()?.yaw_deg).toBeCloseTo(50.79));
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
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
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(lastEye()).toBeNull();
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
  });

  it("marks the registered destination only during movement and preserves the third-person frame", async () => {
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
    const initial = engine.current();
    expect(screen.queryByRole("img", {name:"로봇 이동 목적지 · 식탁"})).toBeNull();
    view.rerender(at(3.5));
    const route = screen.getByRole("img", {name:"로봇 이동 목적지 · 식탁"});
    expect(route).toBeVisible();
    expect(route.querySelector("svg")).toBeNull();
    expect(engine.scene.getObjectByName("cloid-route")?.userData.points.at(-1)).toEqual([9.3,2.7]);
    expect(engine.scene.getObjectByName("cloid-route-arrow")).toBeDefined();
    const transit = engine.current();
    expect(transit.azimuth).not.toBe(initial.azimuth);
    view.rerender(at(4));
    expect(engine.scene.getObjectByName("cloid-route")).toBeUndefined();
    expect(screen.queryByRole("img", {name:"로봇 이동 목적지 · 식탁"})).toBeNull();
    expect(map).toHaveAttribute("aria-label", "집 평면도");
    expect(engine.current().azimuth).not.toBe(transit.azimuth);
    view.rerender(at(3.5));
    expect(screen.getByRole("img", {name:"로봇 이동 목적지 · 식탁"})).toBeVisible();
    expect(engine.current()).toEqual(transit);
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("frames any saved replay like 09: the robot follows that film's registered walks and the camera goes where it works", async () => {
    const film = "44fd268a9ac74ea9320b61001fed991ba016a125af5e78d6ab269c55cb4f9021";
    history.replaceState(null, "", "/?replay=04-8&film=" + film);
    const walks = [
      {fromMs:45800,toMs:52300,to:"table",path:[[9.3,2.7],[9.3,4.5]]},
      {fromMs:63700,toMs:77400,to:"sink",path:[[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,0.9]]},
    ];
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.endsWith(film)
      ? Response.json({track:{...TRACK,sha:film},replay:{use:"video",start:[10.8,2.7],startYaw:118,walks}})
      : new Response(null, {status:404})));
    const frameAt = (ms: number) => {
      const manual = session(ms / 1000, ms);
      manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
      return <RecordedHome session={manual} layout={{...layout,tableId:TABLE,sinkId:SINK}}/>;
    };
    const replay = render(frameAt(59000));
    await waitFor(() => expect(lastEye()?.position).toEqual([9.3,4.5]));
    const view = engine.current();
    const table = toScreen(view, SIZE, planToPixel(mapProjection(CAM,view), HOME.objects.get(TABLE)!.position, .75));
    expect(table.x).toBeGreaterThan(380);
    expect(table.x).toBeLessThan(620);
    expect(table.y).toBeGreaterThan(180);
    expect(table.y).toBeLessThan(430);
    // The robot turns its body along the way, as in 09: the chassis heading comes with the pose.
    expect((engine.setEye.mock.calls.at(-1) as unknown[] | undefined)?.[3]).toEqual(expect.any(Number));
    replay.rerender(frameAt(63700));
    expect(screen.getByRole("img", {name:"로봇 이동 목적지 · 싱크대"})).toBeVisible();
    expect(engine.current().azimuth).not.toBe(view.azimuth);
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
  });

  it("keeps the robot at its start in a saved replay whose film has no registered walks", async () => {
    const film = "6e2a0d36b2e7cbc8c1059d20de28f6843024f19053359bb901735e65e674a1b1";
    history.replaceState(null, "", "/?replay=08-6&film=" + film);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.endsWith("start-pose")
      ? Response.json({ok:true,start:{position:[10.8,2.7],yaw_deg:116}})
      : path.endsWith(film) ? Response.json({track:{...TRACK,sha:film},replay:{use:"yaw",start:[10.8,2.7],startYaw:116,walks:[]}})
      : new Response(null, {status:404})));
    const manual = session(5, 5000);
    manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
    render(<RecordedHome session={manual} layout={{...layout,tableId:TABLE,sinkId:SINK}}/>);
    await waitFor(() => expect(lastEye()?.position).toEqual([10.8,2.7]));
  });

  it("keeps each arrived workspace through command gaps and returns to the sofa and TV after standby", async () => {
    const film = TAKE09_FILM;
    history.replaceState(null, "", "/?replay=09-7-learned&film=" + film);
    const walks = [
      {fromMs:48500,toMs:55500,to:"table",path:[[9.3,2.7],[9.3,4.5]]},
      {fromMs:62500,toMs:72600,to:"sink",path:[[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,0.9]]},
      {fromMs:79200,toMs:94200,to:"standby",room:"living",path:[[6.6,0.9],[6.6,2.7],[9.3,2.7],[9.3,7.2],[7.8,7.2]]},
    ];
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.endsWith(film)
      ? Response.json({track:{...TRACK,sha:film},replay:{use:"video",start:[10.8,2.7],startYaw:117,walks}})
      : new Response(null, {status:404})));
    const sofaId = "sofa_a848b595";
    const tvId = "tv_62442cb3";
    const chairId = "dining_chair_78d2a498";
    const seats = new Map([[sofaId, new Group()], [chairId, new Group()]]);
    engine.find.mockImplementation(id => seats.get(id) ?? null);
    engine.anchor.mockImplementation((id, surface) => {
      const at = HOME.objects.get(id)?.position;
      return surface === "seat" && at && seats.has(id) ? [at[0],.46,at[1]] : null;
    });
    const frameAt = (ms: number) => {
      const manual = session(ms / 1000, ms);
      manual.point.playback!.url = "/api/manual-learning/video/" + film + ".mp4";
      return <RecordedHome session={manual} layout={{...layout,tableId:TABLE,sinkId:SINK,tvId}}/>;
    };
    const expectCentered = (id: string) => {
      const view = engine.current();
      const point = toScreen(view, SIZE, planToPixel(mapProjection(CAM,view), HOME.objects.get(id)!.position, .75));
      expect(point.x).toBeGreaterThan(380);
      expect(point.x).toBeLessThan(620);
      expect(point.y).toBeGreaterThan(180);
      expect(point.y).toBeLessThan(430);
    };
    const replay = render(frameAt(59000));
    await waitFor(() => expect(lastEye()?.position).toEqual([9.3,4.5]));
    expectCentered(TABLE);
    const atTable = engine.current();
    expect(screen.queryByRole("img", {name:/로봇 이동 목적지/})).toBeNull();

    replay.rerender(frameAt(62499));
    expect(engine.current()).toEqual(atTable);
    replay.rerender(frameAt(62500));
    expect(engine.current().azimuth).not.toBe(atTable.azimuth);
    expect(screen.getByRole("img", {name:"로봇 이동 목적지 · 싱크대"})).toBeVisible();
    replay.rerender(frameAt(72600));
    const atSink = engine.current();
    expect(atSink.azimuth).not.toBe(atTable.azimuth);
    expectCentered(SINK);
    replay.rerender(frameAt(76000));
    expectCentered(SINK);
    expect(engine.current()).toEqual(atSink);
    expect(screen.queryByRole("img", {name:/로봇 이동 목적지/})).toBeNull();
    replay.rerender(frameAt(81200));
    expect(screen.getByRole("img", {name:"로봇 이동 목적지 · 대기 자리"})).toBeVisible();
    replay.rerender(frameAt(94200));
    expect(lastEye()?.position).toEqual([7.8,7.2]);
    const atStandby = engine.current();
    expect(atStandby.azimuth).not.toBe(atSink.azimuth);
    expect(screen.queryByRole("img", {name:/로봇 이동 목적지/})).toBeNull();
    replay.rerender(frameAt(111550));
    expect(engine.current()).toEqual(atStandby);

    replay.rerender(frameAt(59000));
    expect(engine.current()).toEqual(atTable);
    replay.rerender(frameAt(45000));
    const living = engine.current();
    expect(living.azimuth).toBe(atStandby.azimuth);
    for (const id of [sofaId,tvId]) {
      const vision = visionPanelSize(SIZE);
      const point = toScreen(living, SIZE, planToPixel(mapProjection(CAM,living), HOME.objects.get(id)!.position, .75));
      expect(point.x).toBeGreaterThan(16);
      expect(point.x).toBeLessThan(SIZE.width - 16);
      expect(point.y).toBeGreaterThan(20);
      expect(point.y).toBeLessThan(SIZE.height - 20);
      expect(point.x > vision.width + 12 || point.y > vision.height + 12).toBe(true);
    }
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

  it("places an observed cup in the native twin for any film, as the live dashboard does", async () => {
    const row = (offsetMs: number, relation: string, object: string): StoredNodeDelivery => ({
      id: offsetMs, session: "s", seq: 0, event: "node_delivery", from: "perception", to: "world", topic: "/perception/scene", scene_kind: "scene",
      message: "", issued_ms: offsetMs, received_ms: offsetMs, recording: { ref: "sha256:" + SHA, offsetMs },
      relations: [{ subject: "cup_1", relation, object, place: "living_room" }],
    });
    engine.contactPoints.mockImplementation(((id: string) => id === TABLE ? [[9.9, .74, 3.9]] : []) as never);
    const manual = session(1.5);
    manual.through = [row(1000, "placed_on", "dining_table"), row(1800, "inside", "sink")];
    const view = render(<RecordedHome session={manual} layout={layout}/>);
    await waitFor(() => expect(engine.scene.getObjectByName("cup_1")?.position.toArray()).toEqual([9.9, .74, 3.9]));
    // Seeking back before the first sighting removes it: the film's time axis decides, not the arrival order.
    view.rerender(<RecordedHome session={{ ...manual, point: { ...manual.point, playback: { ...manual.point.playback!, seconds: .5 } } } as SessionController} layout={layout}/>);
    await waitFor(() => expect(engine.scene.getObjectByName("cup_1")).toBeUndefined());
  });

  it("그 영상의 길이 없으면(404) 지금처럼 시작 자리에 선다", async () => {
    hasTrack = false;
    render(<RecordedHome session={session(1.5)} layout={layout}/>);
    await waitFor(() => expect(lastEye()?.position).toEqual([9, 9]));
    expect(lastEye()).toMatchObject({ yaw_deg: 90, height_m: CLOID.height_m });
  });
});

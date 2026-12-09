import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { DashboardScreen } from "../../src/dashboard/DashboardScreen";
import { useManualSession } from "../../src/dashboard/use-manual-session";
import { ReplayFeedback } from "../../src/dashboard/ReplayControls";
import type { SessionController } from "../../src/dashboard/ManualSessionPane";
import { screenAt } from "./fixtures";

const sha = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";
const session = "resident-run-U1203u";
const home = "mokryeon_180b";
// Snapshot of the original /perception/scene deliveries (09-7 and 09-4 share SHA and segment ID).
const first: StoredNodeDelivery = {
  id: 15, event: "node_delivery", session, seq: 0, from: "perception", to: "world",
  topic: "/perception/scene", message: "사진 관찰 결과", frame_id: "e1", scene_kind: "frame",
  issued_ms: 1796306595512, received_ms: 1796306595916, observed_ms: 1796306590523,
  recording: {ref: "sha256:" + sha, offsetMs: 0},
};
const later = {...first, id: 836, frame_id: "e121", issued_ms: 1796306643505,
  received_ms: 1796306643545, observed_ms: 1796306640918, recording: {ref: "sha256:" + sha, offsetMs: 50373}};

it("공간 핀이 없는 저장 기록에서 컵·TV·사람은 그 영상의 해당 시각까지 관찰한 내용만 보인다", () => {
  const ref = "sha256:" + sha;
  const world = (offsetMs: number, place: string, visible: boolean): StoredNodeDelivery => ({
    ...first, topic:"/world/state", recording:{ref, offsetMs}, spatial:{
      person:{visible,position:null,room_label:null}, objects:[{id:"cup_1", cls:"cup", status:"present",
        position:null, surface:null, surface_label:null, place:{ref,offsetMs,at_ms:first.observed_ms!+offsetMs,value:place}}],
    },
  });
  const tv = {...first, recording:{ref,offsetMs:1600}, relations:[{subject:"tv_1",relation:"turned_on",object:"none",place:"living_room"}]};
  const session = {space:null, through:[world(1200,"in_hand",true), tv, world(2400,"in_sink",false)],
    phoneCommand:null} as unknown as SessionController;
  const view = render(<ReplayFeedback session={session} sha={sha} ms={2500}/>);
  expect(view.container).toHaveTextContent("컵 · 싱크대 안");
  expect(view.container).toHaveTextContent("최근 관찰 · TV 켜짐");
  expect(view.container).toHaveTextContent("화면에 사람 없음");
  view.rerender(<ReplayFeedback session={session} sha={sha} ms={1210}/>);
  expect(view.container).toHaveTextContent("컵 · 손에 있음");
  expect(view.container).toHaveTextContent("화면에 사람 있음");
  expect(view.container).not.toHaveTextContent("TV 켜짐");
});

function Replay() {
  const controller = useManualSession(0, sha);
  if (!controller.point.playback) return null;
  return <>
    <DashboardScreen {...screenAt(0, {manual: controller})}/>
    <button onClick={() => controller.seek(0)}>start</button>
    <button onClick={() => controller.seek(controller.count - 1)}>end</button>
    <button onClick={controller.toggle}>toggle</button>
    {controller.points.filter(p => p.recording).map(p =>
      <button key={p.key} onClick={() => controller.seek(controller.points.indexOf(p))}>{p.key}</button>)}
  </>;
}

function serve(events: StoredNodeDelivery[], currentHome = home) {
  const snapshot = {home: currentHome, session, seq: 0, entries: [],
    runtime: {current: null, cup: null, tv: null, timer: null, decision: null}};
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
    url.includes("/bus?") ? {events} : url.includes("/api/manual-learning") ? snapshot : {},
  )));
}

beforeEach(() => {
  history.replaceState(null, "", "/?replay=09-7&film=" + sha);
  const running = new WeakSet<HTMLMediaElement>();
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "paused", "get").mockImplementation(function(this: HTMLMediaElement) {return !running.has(this);});
  vi.spyOn(media, "currentSrc", "get").mockImplementation(function(this: HTMLMediaElement) {return this.src;});
  vi.spyOn(media, "readyState", "get").mockReturnValue(4);
  vi.spyOn(media, "play").mockImplementation(async function(this: HTMLMediaElement) {
    if (!running.has(this)) {running.add(this); fireEvent.playing(this);}
  });
  vi.spyOn(media, "pause").mockImplementation(function(this: HTMLMediaElement) {
    if (running.delete(this)) fireEvent.pause(this);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const waitCaption = "사용자가 다시 돌아올 수 있으니 잠시 대기해 주세요";
function captionArchive() {
  const task = "wait:userfsm-ugCqQ_m13q2kuifIw9aU_rgMmTY5lE5lkWiTf2iOP48";
  const sent: StoredNodeDelivery = {id: 575, event: "node_delivery", session, seq: 0, from: "phone", to: "recorder",
    topic: "/phone/command_sent", status: "sent", issued_ms: 1796306620548, received_ms: 1796306620552,
    observed_ms: 1796306620547, task_id: task, step_id: task + ":1", message: "폰 연결에 명령 전송", caption: waitCaption};
  const seen = {...first, id: 583, frame_id: "e78", issued_ms: 1796306621321, received_ms: 1796306621325,
    observed_ms: 1796306620804, recording: {ref: "sha256:" + sha, offsetMs: 30372}};
  const cleared: StoredNodeDelivery = {id: 628, event: "node_delivery", session, seq: 0, from: "act", to: "phone",
    topic: "/act/phone_changes", status: "cleared", issued_ms: 1796306624642, received_ms: 1796306624644,
    task_id: task, message: "폰 명령 해제"};
  return [first, sent, seen, cleared, later];
}

it.each([[1920,1080],[1280,848]])("opens the native Vision, Digital Twin and System Monitor at %i × %i", async (width,height) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({width,height}));
  serve([first, later]);
  const {container} = render(<Replay/>);
  const vision = await screen.findByRole("group", {name:"Vision"});
  const video = vision.querySelector("video");
  expect(video).toBeVisible();
  expect(video).toHaveAttribute("src", "/api/replays/09-7/api/manual-learning/video/" + sha + ".mp4");
  const twin = screen.getByRole("group", {name:"Digital Twin"});
  expect(within(twin).getByRole("region", {name:"집 평면도"})).toBeVisible();
  expect(twin).toContainElement(vision);
  const summary = screen.getByRole("group", {name:"System Monitor"});
  expect(within(summary).getByRole("region", {name:"현재 판단"})).toBeVisible();
  expect(within(summary).getByRole("region", {name:"현재 상태"})).toBeVisible();
  const evidence = screen.getByRole("complementary", {name:"관찰 및 실행 기록"});
  expect(within(evidence).getByRole("region", {name:"Scene graph"})).toBeVisible();
  expect(within(evidence).getByRole("region", {name:"Agent Trace"})).toBeVisible();
  expect(evidence).not.toContainElement(summary);
  expect(container.querySelectorAll("video")).toHaveLength(1);
  expect(container.querySelector("iframe")).toBeNull();
});

it("keeps the replay position and play state when settings closes and reopens", async () => {
  serve([first, later]);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({width:1280, height:848}));
  const user = userEvent.setup();
  render(<Replay/>);
  const video = (await screen.findByRole("group", {name:"Vision"})).querySelector("video")!;
  Object.defineProperty(video, "duration", {value:60});
  fireEvent.durationChange(video);
  expect(screen.queryByRole("slider")).toBeNull();
  const open = () => fireEvent.keyDown(window, {key:"1", code:"Digit1", ctrlKey:true});
  open();
  await user.click(await screen.findByRole("button", {name:"일시정지"}));
  const slider = screen.getByRole("slider", {name:"재생 시각"});
  slider.focus();
  await user.keyboard("{Home}{ArrowRight}");
  fireEvent.seeked(video);
  expect(video.currentTime).toBeCloseTo(0.1);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(video.paused).toBe(true);
  open();
  expect(await screen.findByRole("slider", {name:"재생 시각"})).toHaveValue("100");
  await user.click(screen.getByRole("button", {name:"재생"}));
  await user.keyboard("{Escape}");
  expect(video.paused).toBe(false);
  expect(video.currentTime).toBeCloseTo(0.1);
});

it("restores the original phone caption and video time when seeking back across its clearance", async () => {
  serve(captionArchive());
  render(<Replay/>);
  const vision = await screen.findByRole("group", {name:"Vision"});
  const video = vision.querySelector("video")!;
  expect(screen.queryByRole("button", {name:"트윈 제어"})).toBeNull();
  for (const [key, seconds, caption] of [
    ["delivery-583", 30.372, true], ["end", 50.373, false], ["delivery-583", 30.372, true], ["start", 0, false],
  ] as const) {
    fireEvent.click(screen.getByRole("button", {name:key}));
    fireEvent.seeked(video);
    expect(video.currentTime).toBe(seconds);
    expect(vision.querySelector("video")).toBe(video);
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    const settings = await screen.findByRole("dialog", {name:"설정"});
    expect(!!within(settings).queryByText(waitCaption)).toBe(caption);
    fireEvent.keyDown(settings, {key:"Escape"});
    expect(video.currentTime).toBe(seconds);
    // The Vision film is the phone's camera: it carries the command the phone shows at that moment.
    expect(!!within(vision).queryByText(waitCaption)).toBe(caption);
  }
});

it("다른 녹화도 트윈 안에 Vision을 표시한다", async () => {
  history.replaceState(null, "", "/?replay=09-4&film=" + sha);
  vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(DOMRect.fromRect({width:1280,height:848}));
  serve([first,later]);
  render(<Replay/>);
  const vision = await screen.findByRole("group", {name:"Vision"});
  const twin = screen.getByRole("group", {name:"Digital Twin"});
  expect(twin).toContainElement(vision);
  expect(vision.querySelector("video")).toBeVisible();
  expect(screen.queryByRole("button",{name:"로봇 1인칭"})).toBeNull();
});

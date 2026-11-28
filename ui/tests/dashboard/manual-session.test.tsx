import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { ManualFilm, ManualSessionPane } from "../../src/dashboard/ManualSessionPane";
import { deliveriesThrough, recordingAt, sessionTimeline, START } from "../../src/dashboard/manual-timeline";
import { useManualSession } from "../../src/dashboard/use-manual-session";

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
function Screen() {
  const session=useManualSession(true,0);
  return session.latest ? <ManualSessionPane session={session}/> : null;
}
afterEach(() => vi.unstubAllGlobals());
afterEach(() => vi.restoreAllMocks());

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
    const hook=renderHook(()=>useManualSession(true,0));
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
  let time=0;
  vi.spyOn(HTMLMediaElement.prototype,"currentTime","set").mockImplementation(s=>{time=s;seeks.push(s);});
  vi.spyOn(HTMLMediaElement.prototype,"currentTime","get").mockImplementation(()=>time);
  vi.spyOn(HTMLMediaElement.prototype,"readyState","get").mockReturnValue(1);
  vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>{});
  const show=(i:number,playing:boolean,exact=false)=><ManualFilm session={{latest:current,point:points[i]!,playing,seekKey:exact?points[i]!.key:null}}/>;
  const page=render(show(0,true));
  time=10.2;
  page.rerender(show(1,true));
  expect(seeks).toEqual([10]);
  time=12;
  page.rerender(show(3,true));
  page.rerender(show(4,false,true));
  expect(time).toBe(10);
  page.rerender(show(6,false,true));
  expect(page.container.querySelector("video")).toBeNull();
  page.rerender(show(8,false,true));
  expect(page.container.querySelector("video")?.src).toContain(other+".mp4");
  expect(time).toBe(3);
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

it("명시적으로 누른 한 번만 반성을 요청한다", async () => {
  const writes:unknown[]=[];
  const fetcher=vi.fn(async (url:string, init?:RequestInit) => {
    if (init?.method === "POST") writes.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(url.includes("/bus?") ? {events:[]} : initial),{status:200});
  });
  vi.stubGlobal("fetch",fetcher);
  render(<Screen/>);
  const reflect = await screen.findByRole("button",{name:"자기반성하기"});
  expect(writes).toEqual([]);
  for (const name of ["phone","devices","perception","world","brain","goal","manager","act"]) {
    expect(screen.getAllByText(name)).toHaveLength(1);
  }
  fireEvent.click(reflect);
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({expectedSeq:0,requestId:expect.any(String)});
});

it("요청과 결과는 수신 순서로만 나타나며 초기 시점에는 메시지가 없다", () => {
  const reply = {...received,id:3,from:"devices",to:"act",topic:"/device/result",status:"done"};
  const points=sessionTimeline([entry],[received,reply]);
  expect(deliveriesThrough([received,reply],points[0]!)).toEqual([]);
  expect(deliveriesThrough([received,reply],points[2]!)).toEqual([received]);
  expect(deliveriesThrough([received,reply],points[3]!)).toEqual([received,reply]);
});

it("이전으로 돌아가면 당시 빈 FSM을 읽고 반성·가전 명령을 보내지 않는다", async () => {
  const fetcher=vi.fn(async (url:string, init?:RequestInit) => {
    if (init?.method === "POST") throw new Error("unexpected write");
    const value = url.includes("/bus?") ? {events:[received]} : url.endsWith("?seq=0") ? initial : current;
    return new Response(JSON.stringify(value), {status:200});
  });
  vi.stubGlobal("fetch",fetcher);
  render(<Screen/>);
  expect(await screen.findByText("act → devices · TV 끄기 요청")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"이전"}));
  fireEvent.click(screen.getByRole("button",{name:"이전"}));
  await waitFor(() => expect(screen.getByText("FSM v0 · 정책 v0")).toBeInTheDocument());
  expect(screen.getByRole("button",{name:"자기반성하기"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:/사용자 상태/}));
  expect(screen.getByRole("dialog")).toHaveTextContent("아직 학습한 활동 없음");
  expect(screen.getByRole("dialog")).not.toHaveTextContent("TV 시청 끝");
  expect(fetcher.mock.calls.every(([,init]) => !init?.method || init.method === "GET")).toBe(true);
});

it("기록기가 받은 로봇 상태는 상태 카드를 갱신하고 노드 사이 마지막 명령을 유지한다", async () => {
  const robot: StoredNodeDelivery = { ...received, id: 3, from: "act", to: "recorder", topic: "/robot/changes",
    message: "로봇 상태 변경", robot_state: "move" };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes("/bus?") ? { events: [received, robot] } : current))));
  render(<Screen/>);
  expect(await screen.findByText("act → devices · TV 끄기 요청")).toBeInTheDocument();
  expect(screen.getByRole("button", {name: /로봇 상태/})).toHaveTextContent("이동 중");
  expect(screen.queryByText(/→ recorder/)).toBeNull();
});

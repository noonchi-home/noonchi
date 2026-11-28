import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { ManualSessionPane } from "../../src/dashboard/ManualSessionPane";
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

it("과거 관찰은 원본 SHA와 그 장의 재생 시각으로 찾는다", () => {
  const sha = "a7".repeat(32);
  const observation = {scene:"식탁",atMs:1200,actor:"resident" as const,signal:"drinking" as const,target:"cup",
    evidence:{medium:"external" as const,ref:"sha256:"+sha,offsetMs:24100}};
  const view = {...current,entries:[{...entry,observation}]};
  expect(recordingAt(view,START)).toBeNull();
  expect(recordingAt(view,{seq:1,key:"entry-1",atMs:9000})).toEqual({url:"/api/manual-learning/video/"+sha+".mp4",seconds:24.1});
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

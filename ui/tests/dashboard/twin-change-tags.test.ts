import { describe, expect, it } from "vitest";
import { sceneChanges, updateSceneChanges } from "../../src/dashboard/scene-graph";
import { routeArrowPath } from "../../src/dashboard/route-arrow";
import { placeChangeTag } from "../../src/dashboard/twin-change-layout";
import { activeTwinSignals, liveTwinSignals, recordedTwinSignals, twinSignalText, updateLiveTwinPower } from "../../src/dashboard/twin-signals";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";

const placement = {subject:"cup_1", relation:"placed_on", object:"dining_table", place:"kitchen"};
const holding = {subject:"person_1", relation:"holding", object:"cup_1", place:"kitchen"};
const television = {subject:"tv_1", relation:"turned_on", object:"none", place:"living_room"};

describe("world-anchored twin changes", () => {
  it("retains a change over repeated observations, expires it, and preserves exact node identities", () => {
    const first = updateSceneChanges(undefined, 1000, [placement, {...placement, subject:"cup_2"}, television]);
    const repeated = updateSceneChanges(first, 2000, [placement, {...placement, subject:"cup_2"}, television]);
    expect(sceneChanges([repeated], 4000).map(({row, since}) => [row.subject, since])).toEqual([
      ["cup_1", 1000], ["cup_2", 1000], ["tv_1", 1000],
    ]);
    expect(sceneChanges([repeated], 11000)).toEqual([]);
    const moved = updateSceneChanges(repeated, 12000, [holding, television]);
    expect(sceneChanges([moved], 12000).map(({row}) => [row.subject, row.relation, row.object]))
      .toEqual([["person_1", "holding", "cup_1"]]);
    expect(sceneChanges([moved], 11000)).toEqual([]);
  });

  it("keeps the latest observed posture across consecutive samples and clears it after a scene without the person", () => {
    const person = {subject:"person", relation:"standing_at", object:"dining_table", place:"living_room"};
    const standing = updateSceneChanges(undefined,26370,[{...person,object:"chair"}]);
    const closer = updateSceneChanges(undefined,27000,[{...person,object:"chair"}]);
    const table = updateSceneChanges(standing,28372,[person]);
    const repeated = updateSceneChanges(table,30372,[person]);
    expect(sceneChanges([repeated,closer],33000).map(change => change.row.object)).toEqual(["dining_table"]);
    const again = updateSceneChanges(repeated,35000,[person]);
    expect(sceneChanges([again],35500).map(change => change.row.object)).toEqual(["dining_table"]);
    const floor = updateSceneChanges(again,36000,[{...person,object:"floor"}]);
    expect(sceneChanges([floor],36000).map(change => change.row.object)).toEqual(["floor"]);
    const gone = updateSceneChanges(floor,37000,[]);
    expect(sceneChanges([gone,closer],37000)).toEqual([]);
  });

  it("keeps a substantive relation ahead of a newer room-only observation", () => {
    const first = updateSceneChanges(undefined, 1000, [placement]);
    const repeated = updateSceneChanges(first, 2000, [{subject:"chair", relation:"kitchen", object:"none", place:"kitchen"}, placement]);
    expect(sceneChanges([repeated], 2000).map(({row}) => row.subject)).toEqual(["cup_1","chair"]);
  });

  it("hides the tag when Vision obscures the target or leaves no room above it", () => {
    const vision = {x0:12, y0:12, x1:174, y1:104};
    const size = {width:500, height:250};
    expect(placeChangeTag({x:90, y:80}, {width:130,height:26}, size, [vision])).toBeNull();
    expect(placeChangeTag({x:140,y:115}, {width:130,height:26}, size, [vision])).toBeNull();
  });

  it("keeps nearby tags apart without losing the dots, including an anchor near the panel edge", () => {
    const box = {width:320,height:205};
    const tag = {width:132,height:34};
    const vision = {x0:8,y0:8,x1:175,y1:100};
    const first = placeChangeTag({x:307,y:70},tag,box,[vision]);
    expect(first).not.toBeNull();
    expect(first!.x1).toBeLessThanOrEqual(312);
    expect(first!.y1).toBeLessThan(64);
    const second = placeChangeTag({x:287,y:110},tag,box,[vision,first!]);
    expect(second).not.toBeNull();
    expect(second!.y1).toBeLessThan(110);
    expect(second!.x1 <= first!.x0 || second!.x0 >= first!.x1 ||
      second!.y0 >= first!.y1 || second!.y1 <= first!.y0).toBe(true);
  });

  it("places face and cup tags above nearby dots without covering either target", () => {
    const box = {width:1159,height:904};
    const head = {x:676,y:546};
    const cup = {x:703,y:551};
    const posture = placeChangeTag(head,{width:183,height:54},box,[],[cup]);
    expect(posture).not.toBeNull();
    const drink = placeChangeTag(cup,{width:175,height:54},box,[posture!],[head]);
    expect(drink).not.toBeNull();
    expect(posture!.y1).toBeLessThan(head.y);
    expect(drink!.y1).toBeLessThan(cup.y);
    expect(drink!.x0 - posture!.x1).toBeGreaterThan(0);
  });

  it("floats above a clear anchor with room for the dotted leader", () => {
    const position = placeChangeTag({x:250,y:145}, {width:130,height:26}, {width:500,height:280}, []);
    expect(position).not.toBeNull();
    expect(position?.x0).toBeLessThan(250);
    expect(position?.x1).toBeGreaterThan(250);
    expect(145 - (position?.y1 ?? 145)).toBeGreaterThanOrEqual(18);
  });

  it("uses the last distinct part of the visible route to point the arrow", () => {
    expect(routeArrowPath([{x:0,y:0},{x:20,y:0},{x:20,y:20},{x:20,y:20}]))
      .toBe("M0,0L20,0L20,20M15,10L20,20L25,10");
    expect(routeArrowPath([{x:10,y:20},{x:10,y:20}])).toBe("");
  });
});


it("replays power readbacks and requests on the delivery timeline without repeating the relay or claiming IR", () => {
  const device = "tv_living";
  const point = (at: number, fields: Partial<StoredNodeDelivery>) => ({
    key:"point-" + at, seq:0, atMs:100000+at, playback:{url:"test.mp4",seconds:at/1000},
    delivery:{id:at,seq:0,session:"s",event:"node_delivery",topic:"/device/changes",from:"devices",to:"world",
      received_ms:100000+at,issued_ms:100000+at,message:"",device_id:device,...fields} satisfies StoredNodeDelivery,
  });
  const history = recordedTwinSignals([
    point(0,{power:"off",state_source:"twin",status:"simulated"}),
    point(38637,{power:"on",state_source:"relay",status:"confirmed"}),
    point(96025,{power:"on",state_source:"relay",status:"confirmed"}),
    point(110903,{topic:"/device/command",from:"act",to:"devices",status:"requested",command_id:"off",message:"TV 끄기 요청"}),
    point(110905,{topic:"/device/result",from:"devices",to:"act",status:"unknown",command_id:"off",disposition:"recording_received"}),
  ],device);
  const active = (at: number) => activeTwinSignals(history,at);
  expect(active(38636)).toEqual([]);
  expect(active(38637).map(twinSignalText)).toEqual([{text:"TV 켜짐",source:"중계기 신호"}]);
  expect(active(96025)).toEqual([]);
  expect(active(112183).map(signal => signal.kind)).toEqual(["device-command"]);
  expect(active(112183).map(twinSignalText)).toEqual([{text:"TV 끄기 명령 전송",source:"기기 노드"}]);
  expect(active(38637).map(signal => signal.kind)).toEqual(["power"]);
});

it("recognizes an outbound TV remote signal and ignores a human button press", () => {
  const device = "tv_living";
  const row: TraceRow = {id:"a",activity_id:"one",rev:1,refs:{object_id:device},event:"remote_sent",state:"done",kind:"TOOL",
    name:"",input:"",output:"",started_ms:1500,ended_ms:1500};
  const pressed: TraceRow = {...row,id:"b",event:"remote_pressed",kind:"OBSERVATION",started_ms:1600,ended_ms:1600};
  const tvs = new Set([device]);
  const readback = {id:device,online:true,twin:{power:"on"},matter:{},updatedAt:new Date(1000).toISOString(),
    readback:{source:"relay" as const,deviceId:device,at:new Date(1000).toISOString()}};
  const power = updateLiveTwinPower(undefined,readback);
  expect(liveTwinSignals(power,[row,pressed],tvs,1600).map(twinSignalText)).toEqual([
    {text:"TV 리모컨 신호 전송",source:"적외선"},
    {text:"TV 켜짐",source:"중계기 신호"},
  ]);
  expect(liveTwinSignals(undefined,[pressed],tvs,1600)).toEqual([]);
});

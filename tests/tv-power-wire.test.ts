import { afterEach, describe, expect, it, vi } from "vitest";
import { BusNode, MemoryBus, Outbox, VirtualClock } from "../src/bus/index.js";
import type { PowerStamp } from "../src/contract/devices.js";
import type { ToolResult } from "../src/agent/index.js";
import { settle } from "../src/record/replay.js";
import { TvPowerWire } from "../src/server/home/tv-power-wire.js";
import type { StoredNodeDelivery } from "../src/contract/node-delivery.js";
import { deliveries, sessionBus } from "../src/server/home/node-deliveries.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { WorldState } from "../src/world/index.js";
import type { WorldObject } from "../src/contract/world.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function house(opts: { initial?: "on" | "off"; result?: ToolResult; noReply?: boolean; recording?: boolean } = {}) {
  const db = HistoryDb.open(":memory:");
  const epoch = {boot:"one", home:"house#1"};
  const clock = new VirtualClock(10);
  const log = () => {};
  const raw = new MemoryBus({clock, warn:log});
  const session = {session:"private-test", cursor:1};
  const bus = sessionBus(raw, epoch, session, () => clock.now(), event =>
    db.add("household", event.received_ms, event.message, {subject:session.session, data:{...event, home_id:"house"}}));
  const act = new BusNode({name:"act", bus, clock, epoch, log});
  const devices = new BusNode({name:"devices", bus, clock, epoch, log});
  const out = new Outbox(act, {clock, log});
  const wire = new TvPowerWire(clock, () => out);
  let power: PowerStamp = {power:opts.initial ?? "on", generation:3, command_id:null};
  const run = vi.fn(async (_tool: string, _device: string, _args: Record<string,unknown>, _live:()=>boolean, id?:string): Promise<ToolResult> => {
    if (opts.result) return opts.result;
    power = {power:"off", generation:3, command_id:id ?? null};
    return {ok:true, state:{power:"off"}};
  });
  wire.listenAct(act);
  if (!opts.noReply) wire.listenDevices(devices, new Outbox(devices, {clock, log}), opts.recording ? null : {run}, () => power);
  const nodes = [act, devices];
  for (const n of nodes) { await n.prepare(); n.start(); }
  cleanup.push(async () => { wire.close(); for (const n of nodes) await n.stop(); await raw.close(); db.close(); });
  const read = (q: {seq?:number; atMs?:number; afterId?:number; limit?:number} = {}): StoredNodeDelivery[] =>
    deliveries(db, session.session, "house", {afterId:0, limit:50, ...q});
  return {raw, nodes, wire, run, act, clock, out, read, session, devices};
}

describe("TV power command on the node bus", () => {
  it("acknowledges a recording request at devices without a physical operation or a claimed power change", async () => {
    const h = await house({recording:true});
    const requested = h.wire.request("tv","turn_off","learned-choice",()=>true);
    await settle(h.raw,h.nodes);
    expect(await requested).toMatchObject({ok:false,unverified:true});
    expect(h.run).not.toHaveBeenCalled();
    expect(h.read()).toEqual(expect.arrayContaining([
      expect.objectContaining({topic:"/device/command",from:"act",to:"devices",command_id:"learned-choice"}),
      expect.objectContaining({topic:"/device/result",from:"devices",to:"act",command_id:"learned-choice",status:"unknown",disposition:"recording_received"}),
    ]));
  });
  it("records an original movie offset only for a corresponding received camera frame", async () => {
    const db = HistoryDb.open(":memory:");
    const epoch={boot:"one",home:"house#1"}, clock=new VirtualClock(9000);
    const raw=new MemoryBus({clock});
    const ref="sha256:"+"a1".repeat(32);
    const lookup=vi.fn((at:number)=>at===1000 ? {ref,offsetMs:8900} : null);
    const bus=sessionBus(raw,epoch,{session:"resident",cursor:0},()=>clock.now(), e=>
      db.add("household",e.received_ms,e.message,{subject:e.session,data:{...e,home_id:"house"}}),lookup);
    const nodes=(["perception","world","act","devices","goal"] as const).map(name=>new BusNode({name,bus,clock,epoch}));
    const [perception,world,act,devices,goal]=nodes;
    world!.on("/perception/scene",()=>{});
    goal!.on("/world/tv_watching",()=>{});
    goal!.on("/device/changes",()=>{});
    devices!.on("/device/command",()=>{});
    try {
      for (const n of nodes) {await n.prepare();n.start();}
      const eye={position:[2,4] as [number,number],height_m:1.4,yaw_deg:55,pitch_deg:0};
      const frame={id:"first",capturedAtMs:1000,latestAtMs:1030,width:100,height:100,eye,view:null};
      await perception!.publish("/perception/scene",{kind:"frame",frame,dets:[]});
      await perception!.publish("/perception/scene",{kind:"scene",frame_id:"first",observed_ms:1000,scene:{observations:[]}});
      await perception!.publish("/perception/scene",{kind:"frame",frame:{...frame,id:"new",capturedAtMs:1001},dets:[]});
      await act!.publish("/device/command",{command_id:"req",device_id:"tv",deadline_ms:9900,tool:"turn_off"});
      await settle(raw,nodes);
      const rows=deliveries(db,"resident","house",{seq:0,afterId:0,limit:20});
      expect(rows.filter(e=>e.topic==="/perception/scene").map(e=>[e.observed_ms,e.recording])).toEqual([
        [1000,{ref,offsetMs:8900}],[1000,{ref,offsetMs:8900}],[1001,null],
      ]);
      expect(rows.find(e=>e.topic==="/device/command")).not.toHaveProperty("recording");
      expect(rows[0]).toMatchObject({camera:eye,camera_source:"video"});
      expect(rows[1]).not.toHaveProperty("camera");
      expect(lookup.mock.calls.flat()).toEqual([1000,1000,1001]);
      await world!.publish("/world/tv_watching",{device_id:"tv",observed_ms:1000,rev:2});
      await settle(raw,nodes);
      const recorded=deliveries(db,"resident","house",{seq:0,afterId:rows.at(-1)!.id,limit:20});
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({from:"world",to:"goal",device_id:"tv",received_ms:9000,
        observed_ms:1000,recording:{ref,offsetMs:8900},message:"사용자가 TV를 시청함"});
      const at = new Date(1000).toISOString();
      await devices!.publish("/device/changes",{id:"tv",state:{id:"tv",online:true,twin:{power:"off"},matter:{},updatedAt:at,
        vision:{at,applied:true,twin:{power:"off"},evidence:{power:{seenAt:1000,explicit:true}}}},note:{source:"video"}});
      await settle(raw,nodes);
      expect(deliveries(db,"resident","house",{seq:0,afterId:recorded[0]!.id,limit:20})).toEqual([
        expect.objectContaining({topic:"/device/changes",power:"off",observed_ms:1000,recording:{ref,offsetMs:8900}})]);
    } finally {for(const n of nodes) await n.stop();await raw.close();db.close();}
  });

  it("archives same-film world positions once per change and clears stale positions on a new clip or rewind", async () => {
    const epoch={boot:"one",home:"house"}, clock=new VirtualClock(9000), raw=new MemoryBus({clock});
    const clips=new Map([[10,{ref:"a",offsetMs:10}],[20,{ref:"b",offsetMs:10}],[30,{ref:"b",offsetMs:20}],[40,{ref:"b",offsetMs:5}],
      [50,{ref:"b",offsetMs:15}],[60,{ref:"b",offsetMs:25}]]);
    const rows:StoredNodeDelivery[]=[];
    const bus=sessionBus(raw,epoch,{session:"resident",cursor:0},()=>clock.now(), e=>rows.push({...e,id:rows.length+1}),at=>clips.get(at),
      at=>at>=70 ? "camera" : "video",at=>at===60 ? "retry" : "one");
    const world=new BusNode({name:"world",bus,clock,epoch}), brain=new BusNode({name:"brain",bus,clock,epoch});
    brain.on("/world/state",()=>{});
    const empty=new WorldState({surfaces:()=>[],floorAt:()=>0,roomAt:()=>null,devices:()=>[]}).view(0);
    const cup:WorldObject={id:"cup_1",cls:"cup",status:"present",position:[2,.7,1],error_m:null,surface:"desk",surface_label:"식탁",room:null,
      first_seen_ms:10,last_seen_ms:10,last_in_view_ms:10,answered_ms:null,facts:{},devices:[],closer_hold:false,followed_by:null};
    let rev=0;
    async function sample(at:number, last:number, placeAt=last, certainty:"inferred"|"confirmed"="confirmed", revision=++rev) {
      await world.publish("/world/state",{rev:revision,view:{...empty,at_ms:clock.now(),frame_ms:at,objects:[{...cup,last_seen_ms:last,
        facts:{place:{value:"in_sink",at_ms:placeAt,since_ms:placeAt,certainty}}}],
        person:{...empty.person,visible:true,last_seen_ms:at,position_ms:last,position:[1,2],room_label:"거실"}}});
      await settle(raw,[world,brain]);
    }
    try {
      for (const node of [world,brain]) {await node.prepare();node.start();}
      await sample(10,10); await sample(10,10); await sample(20,10); await sample(30,30); await sample(40,30);
      expect(rows.map(row=>[row.recording,row.spatial?.person.position,row.spatial?.objects.map(o=>o.id)])).toEqual([
        [clips.get(10),[1,2],["cup_1"]], [clips.get(20),null,[]], [clips.get(30),[1,2],["cup_1"]], [clips.get(40),null,[]],
      ]);
      await sample(50,50,40);
      expect(rows.at(-1)?.spatial?.objects[0]?.place).toEqual({value:"in_sink",ref:"b",offsetMs:5,at_ms:40,videoRun:"one"});
      for (const placeAt of [30,60]) {
        await sample(50,50,placeAt);
        expect(rows.at(-1)?.spatial?.objects[0]).not.toHaveProperty("place");
      }
      await sample(50,50,50,"inferred");
      expect(rows.at(-1)?.spatial?.objects[0]).not.toHaveProperty("place");
      await sample(50,50,50,"confirmed",rev);
      expect(rows.at(-1)?.spatial?.objects[0]?.place?.offsetMs).toBe(15);
      await sample(60,60,50);
      expect(rows.at(-1)?.spatial?.objects[0]).not.toHaveProperty("place");
      await sample(70,70);
      expect(rows.at(-1)?.spatial?.objects[0]?.place).toEqual({value:"in_sink",ref:"live:one",offsetMs:70,at_ms:70});
      await world.publish("/world/state",{rev:++rev,view:{...empty,frame_ms:80,
        objects:[{...cup,status:"gone",last_seen_ms:70,gone_at_ms:75}]}});
      await settle(raw,[world,brain]);
      expect(rows.at(-1)?.spatial?.objects[0]?.gone).toEqual({ref:"live:one",offsetMs:75,at_ms:75});
      // The person's count and the frame they came into view travel with the position: a replay holds a pose as the live twin does.
      await world.publish("/world/state",{rev:++rev,view:{...empty,at_ms:clock.now(),frame_ms:82,
        person:{...empty.person,visible:true,count:1,since_ms:70,last_seen_ms:82,position_ms:82,position:[1,2],room_label:"거실"}}});
      await settle(raw,[world,brain]);
      expect(rows.at(-1)?.spatial?.person).toEqual({visible:true,position:[1,2],room_label:"거실",count:1,
        since:{ref:"live:one",offsetMs:70,at_ms:70}});
    } finally {await brain.stop();await world.stop();await raw.close();}
  });
  it("correlates actual device receipt, result and duplicate delivery with one operation", async () => {
    const h = await house();
    const request = h.wire.request("tv","turn_off","choice",() => true);
    await settle(h.raw, h.nodes);
    expect(await request).toMatchObject({ok:true, state:{power:"off"}});
    const rows = h.read();
    expect(rows.map(e => [e.from,e.to,e.topic,e.status,e.device_id,e.command_id])).toEqual([
      ["act","devices","/device/command","requested","tv","choice"],
      ["devices","act","/device/result","done","tv","choice"],
    ]);
    expect(rows.some(e => e.status === "confirmed")).toBe(false);
    expect(h.read({seq:0})).toEqual([]);
    expect(h.read({atMs:9})).toEqual([]);
    expect(h.read({afterId:rows[0]!.id})).toEqual([rows[1]]);
    h.clock.set(11);
    h.session.cursor = 2;
    await h.act.publish("/device/command",{command_id:"choice", device_id:"tv", deadline_ms:12_010, tool:"turn_off"});
    await settle(h.raw, h.nodes);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.read({seq:1,atMs:11})).toEqual(rows);
    expect(h.read({seq:2,atMs:10})).toEqual(rows);
    expect(h.read().at(-1)?.status).toBe("done");
  });

  it.each([
    [{initial:"off" as const}, "done", "already_set", 0],
    [{result:{ok:false,error:"disconnected"}}, "failed", "requested", 1],
    [{result:{ok:true,unverified:true as const}}, "unknown", "requested", 1],
    [{result:{ok:true,state:{power:"off"}}}, "unknown", "requested", 1],
  ])("preserves ACK, no-op and unavailable confirmation separately", async (options, status, disposition, calls) => {
    const h = await house(options);
    const request = h.wire.request("tv","turn_off","choice",() => true);
    await settle(h.raw, h.nodes);
    expect(h.read().at(-1)).toMatchObject({topic:"/device/result",status,disposition});
    expect(h.run).toHaveBeenCalledTimes(calls);
    const response = await request;
    if (disposition === "already_set") expect(response.data).toBe("already_set");
    else expect(response).toMatchObject({ok:false, ...(status === "unknown" ? {unverified:true} : {})});
  });

  it("drops revoked work at the receiver, and times out without inventing a reply", async () => {
    const h = await house();
    let live = true;
    const request = h.wire.request("tv","turn_off","cancelled",() => live);
    live = false;
    await settle(h.raw, h.nodes);
    expect((await request).ok).toBe(false);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.read().at(-1)).toMatchObject({status:"failed",disposition:"not_sent"});
    const disconnected = await house({noReply:true});
    const missing = disconnected.wire.request("tv","turn_off","no-receiver",() => true);
    await disconnected.clock.advanceTo(12_010);
    expect(await missing).toMatchObject({ok:false,unverified:true});
    expect(disconnected.read()).toEqual([]);
  });
});

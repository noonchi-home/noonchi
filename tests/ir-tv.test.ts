import { afterEach, expect, it, vi } from "vitest";
import { SignalHub } from "../src/devices/hub/signals.js";
import { MemoryHub } from "../src/devices/hub/memory.js";
import { describeDevice } from "../src/devices/mapping.js";
import type { IrPort, IrConfig } from "../src/devices/hub/ir.js";

const id = "screen-1";
const attrs = { power:["on","off"] };
const spec = { id, label:"TV", room:"living", roomLabel:"거실", twinType:"tv", twinAttrs:attrs, ...describeDevice("tv", attrs)! };
const codes = {on:"NEC:0004:08",off:"NEC:0004:09",toggle:"NEC:0004:07"};
const active: SignalHub[] = [];
function setup(keys: IrConfig["codes"] = codes) {
  vi.useFakeTimers({now:10000});
  const hub = new SignalHub(new MemoryHub([spec], {[id]:{power:"on"}}));
  active.push(hub);
  const writes: string[] = [];
  let rx!: (line:string)=>void, lost!: ()=>void;
  const open: IrPort = (_port,line,closed) => {
    rx=line; lost=closed;
    return {send: l=>writes.push(l), close:()=>{}};
  };
  hub.setInfrared({device:id,port:"COM3",codes:keys,offBelow:200,onAbove:350,holdMs:600,confirmOnMs:4000,confirmOffMs:4000},open);
  const states: string[]=[];
  hub.subscribe(s=>states.push(String(s.twin.power)));
  rx("ready");
  const light = (v:number, n=7) => {
    for(let i=0;i<n;i++){vi.advanceTimersByTime(100);rx("light "+v);}
  };
  return {hub,rx,lost,writes,light,states};
}
afterEach(async()=>{for(const h of active.splice(0)) await h.stop(); vi.useRealTimers();});

it("sends the discrete code once and confirms only from continuous post-transmission light samples",async()=>{
  const {hub,rx,light,writes}=setup();
  expect(hub.get(id)?.twin.power).toBeUndefined();
  light(750);
  expect(hub.powerStamp(id)?.power).toBe("on");
  const before=hub.powerStamp(id)!.generation;
  const result=hub.command(id,{type:"off"},"automatic-1");
  expect(writes).toEqual(["send "+codes.off]);
  expect((await hub.command(id,{type:"off"},"another")).ok).toBe(false);
  rx("sent "+codes.off);
  light(80,3); light(280,1); light(80,6);
  expect(hub.powerStamp(id)?.command_id).toBeNull();
  light(80,1);
  expect(await result).toMatchObject({ok:true,outcome:"done",state:{twin:{power:"off"}}});
  expect(hub.powerStamp(id)).toEqual({power:"off",generation:before,command_id:"automatic-1"});
  const gen=hub.powerStamp(id)!.generation;
  rx("remote NEC:0004:12");
  expect(hub.powerStamp(id)?.generation).toBe(gen);
  rx("remote "+codes.off);
  expect(hub.powerStamp(id)).toMatchObject({generation:gen+1, command_id:null});
  expect(writes).toHaveLength(1);
});
it("treats repeated handshake replies as harmless and a real board reboot as a loss of confirmation", async () => {
  const {hub,rx,light}=setup();
  light(800);
  const known=hub.powerStamp(id);
  rx("ready");
  expect(hub.powerStamp(id)).toEqual(known);
  const pending=hub.command(id,{type:"off"},"auto");
  rx("boot");
  expect((await pending).ok).toBe(false);
  expect(hub.get(id)?.online).toBe(false);
  rx("ready");
  expect(hub.get(id)?.online).toBe(true);
  expect(hub.powerStamp(id)?.power).toBeNull();
});

it("confirms the result of a discrete off key without claiming that a stale screen was ours to turn off", async () => {
  const {hub,rx,light}=setup();
  light(800);
  vi.advanceTimersByTime(6000);
  const p=hub.command(id,{type:"off"},"automation");
  rx("sent "+codes.off);
  light(50);
  expect((await p).ok).toBe(true);
  expect(hub.powerStamp(id)).toMatchObject({power:"off",command_id:null});
});

it("빛 센서 없이 전원 단추만 등록된 TV에 끄기: 전원 코드를 한 번 보내고 카메라 화면 꺼짐으로 확인한다", async () => {
  const {hub, rx, writes} = setup({toggle:codes.toggle});
  rx("light none");
  const seen = (p: string) => { const at = Date.now(); hub.observe(id, {power:p}, at, {power:{seenAt:at,explicit:true}}); };
  seen("on");
  const p = hub.command(id, {type:"off"}, "auto");
  expect(writes).toEqual(["send "+codes.toggle]);
  expect(await hub.command(id, {type:"off"}, "again")).toMatchObject({ok:false, outcome:"not_sent"});
  rx("sent "+codes.toggle);
  vi.advanceTimersByTime(300);
  seen("off");
  expect(await p).toMatchObject({ok:true, outcome:"done"});
  expect(hub.powerStamp(id)).toMatchObject({power:"off", command_id:"auto"});
  expect(writes).toEqual(["send "+codes.toggle]);
});

it("카메라가 이미 꺼짐을 알면 전원 코드를 보내지 않고 끝낸다(꺼진 TV를 켜 버리지 않는다)", async () => {
  const {hub, rx, writes} = setup({toggle:codes.toggle});
  rx("light none");
  const at = Date.now();
  hub.observe(id, {power:"off"}, at, {power:{seenAt:at,explicit:true}});
  expect(await hub.command(id, {type:"off"}, "auto")).toMatchObject({ok:true, outcome:"done"});
  expect(writes).toEqual([]);
});

it("전원 상태를 몰라도 전원 코드를 보내고, 확인하지 못하면 실패로 끝내며 우리 것으로 두지 않는다", async () => {
  const {hub, rx, writes} = setup({toggle:codes.toggle});
  const p = hub.command(id, {type:"off"}, "auto");
  rx("sent "+codes.toggle);
  vi.advanceTimersByTime(4050);
  expect((await p).ok).toBe(false);
  expect(writes).toEqual(["send "+codes.toggle]);
  expect(hub.powerStamp(id)?.command_id).toBeNull();
});

it("끄기 전용 단추도 전원 단추도 없으면 보내지 않고 거절한다", async () => {
  const {hub, writes} = setup({on:codes.on});
  expect(await hub.command(id, {type:"off"}, "auto")).toMatchObject({ok:false, outcome:"not_sent", error:"등록한 TV 전원 단추가 없어요."});
  expect(writes).toEqual([]);
});
it("uses fresh explicit screen evidence only without a live light sensor",async()=>{
  const {hub,rx,writes,light}=setup();
  const see=(p:string,stamp:number,explicit=true)=>hub.observe(id,{power:p},stamp,{power:{seenAt:stamp,explicit}});
  light(800);
  see("off",Date.now());
  expect(hub.get(id)?.twin.power).toBe("on");
  rx("light none");
  const sent=Date.now();
  const p=hub.command(id,{type:"off"},"auto");
  rx("sent "+codes.off);
  vi.advanceTimersByTime(100);
  see("off",sent-10); see("off",Date.now(),false);
  expect(hub.powerStamp(id)?.command_id).toBeNull();
  vi.advanceTimersByTime(100);
  see("off",Date.now());
  expect(await p).toMatchObject({ok:true,outcome:"done"});
  expect(hub.powerStamp(id)).toMatchObject({power:"off",command_id:"auto"});
  expect(writes).toHaveLength(1);
});
it("accepts two new explicit photos after a manual key even if the earlier VLM streak started before it", () => {
  const {hub,rx}=setup();
  rx("light none");
  const first=Date.now();
  const seen=()=>hub.observe(id,{power:"on"},Date.now(),{power:{seenAt:first,explicit:true}});
  seen();
  vi.advanceTimersByTime(100);
  rx("remote "+codes.on);
  vi.advanceTimersByTime(200);
  seen();
  expect(hub.powerStamp(id)?.power).toBeNull();
  vi.advanceTimersByTime(1100);
  seen();
  expect(hub.powerStamp(id)).toMatchObject({power:"on",command_id:null});
});

it.each(["manual","disconnect","stop"] as const)("interrupts an outstanding send on %s without later claiming it",async(kind)=>{
  const {hub,rx,lost,light,writes}=setup();
  light(800);
  const p=hub.command(id,{type:"off"},"old");
  rx("sent "+codes.off);
  if(kind==="manual") rx("remote "+codes.toggle);
  if(kind==="disconnect") lost();
  if(kind==="stop") await hub.stop();
  expect((await p).ok).toBe(false);
  light(50);
  expect(hub.powerStamp(id)?.command_id).not.toBe("old");
  expect(writes).toHaveLength(1);
});
it("waits longer for a TV to come on than to go off: on confirms after 6 s of warm-up, off still fails after its own window", async () => {
  vi.useFakeTimers({now:10000});
  const hub = new SignalHub(new MemoryHub([spec], {[id]:{power:"off"}}));
  active.push(hub);
  let rx!: (line:string)=>void;
  const open: IrPort = (_port,line) => { rx=line; return {send:()=>{}, close:()=>{}}; };
  hub.setInfrared({device:id,port:"COM3",codes,offBelow:200,onAbove:350,holdMs:600,confirmOnMs:8000,confirmOffMs:4000},open);
  rx("ready");
  const light = (v:number, n=7) => { for(let i=0;i<n;i++){vi.advanceTimersByTime(100);rx("light "+v);} };
  light(80);
  expect(hub.powerStamp(id)?.power).toBe("off");
  const on = hub.command(id,{type:"on"},"automatic-on");
  rx("sent "+codes.on);
  // 화면이 켜지는 데 6초쯤 걸리는 TV: 그동안 어두움
  for (let i=0;i<55;i++){vi.advanceTimersByTime(100);rx("light 80");}
  light(800);
  expect(await on).toMatchObject({ok:true,outcome:"done"});
  expect(hub.powerStamp(id)).toMatchObject({power:"on",command_id:"automatic-on"});
  const off = hub.command(id,{type:"off"},"automatic-off");
  rx("sent "+codes.off);
  for (let i=0;i<41;i++){vi.advanceTimersByTime(100);rx("light 800");}
  expect((await off).ok).toBe(false);
});

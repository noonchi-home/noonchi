import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type WebSocket from "ws";
import { ManualLearning } from "../src/brain/manual/store.js";
import { sourceKey } from "../src/brain/manual/runtime.js";
import type { ManualEvidence } from "../src/contract/manual-learning.js";
import { ManualTv } from "../src/server/home/manual-tv.js";
import { encodeFramePacket } from "../src/phone/packet.js";
import { createPhoneServer } from "../src/phone/server.js";
import { videoExecutionEnv } from "../src/server/video-execution.js";
import { openPhone, openWebSocket } from "./helpers/ws.js";

it("isolates playback in its own local home independently of the filming hardware configuration", () => {
  const settings = {NOONCHI_VIDEO_EXECUTION:"1",RUNTIME_DIR:"film",NOONCHI_LEARNING_SESSION:"one",PHONE_VIDEO_DIR:"clips",
    HUB:"matter",HOST:"0.0.0.0",PHONE_HOST:"0.0.0.0",TV_RELAY_URL:"appliance",THINQ_REGION:"kic",REDIS_URL:"shared"};
  const env = videoExecutionEnv(settings);
  expect(env).toMatchObject({RUNTIME_DIR:join("film","video-execution"),NOONCHI_LEARNING_SESSION:"one",HUB:"memory",
    HOST:"127.0.0.1",PHONE_HOST:"127.0.0.1",REDIS_URL:""});
  expect(env).not.toHaveProperty("TV_RELAY_URL");
  expect(env).not.toHaveProperty("THINQ_REGION");
  expect(videoExecutionEnv({HUB:"matter"})).toEqual({HUB:"matter"});
  expect(() => videoExecutionEnv({...settings,NOONCHI_LEARNING_SESSION:""})).toThrow();
});

it("sends commands to the sole playback phone and binds each camera observation to that socket", async () => {
  const dir = mkdtempSync(join(tmpdir(),"video-execution-"));
  const clip = "a".repeat(64)+".mp4";
  writeFileSync(join(dir,clip),"media");
  writeFileSync(join(dir,"sources.json"),JSON.stringify([{ref:clip.slice(0,64),phone:"/phone/?clip="+clip,source:"take.mov",durationMs:1000}]));
  let frames = 0;
  const phone = createPhoneServer({sync:{landmarks:[],walls:[]},onEye:()=>{},log:()=>{},onEngine:()=>{frames++;},
    videoExecution:true,recordVideoEvidence:true,videoDir:dir,recordingScenes:{has:name=>name===clip,phoneFrames:()=>""}});
  const {port} = await phone.listen(0,"127.0.0.1");
  const url = "ws://127.0.0.1:"+port+"/phone/events";
  const rejected = async (address: string) => {
    let closed!: Promise<number>;
    await openWebSocket(address,{setup:ws=>{ closed = new Promise(resolve=>ws.once("close",resolve)); }});
    expect(await closed).toBe(1008);
  };
  const messages: string[] = [];
  const connect = () => openPhone(url+"?video="+clip,{setup:ws=>ws.on("message",data=>messages.push(String(data)))});
  const send = (ws:WebSocket,name:string,at:number,offsetMs=50) => ws.send(encodeFramePacket({kind:"engine",width:64,height:64,
    media:{clip:name,offsetMs},captured_at:at,time_err_ms:0},Buffer.from([0xff,0xd8,0xff,0xd9])));
  try {
    await rejected(url);
    const ws = await connect();
    await rejected(url+"?video="+clip);
    expect(phone.acceptsManualActions()).toBe(false);
    const now = Date.now();
    send(ws,"another.mp4",now-1);
    send(ws,clip,now);
    await expect.poll(()=>frames).toBe(1);
    const fact = phone.cameraInput("boot",now).evidence!;
    expect(fact).toEqual({medium:"video",ref:"sha256:"+clip.slice(0,64),offsetMs:50});
    const first = phone.videoRun(fact);
    expect(first).toBeTruthy();
    expect(phone.videoRun({...fact})).toBeUndefined();
    phone.command({type:"command",id:"plan:manual-one",step:"cup",text:"컵을 확인해 주세요.",choices:[],target:null,vision:null,speak:false});
    await expect.poll(()=>messages.some(raw=>JSON.parse(raw).id==="plan:manual-one")).toBe(true);
    const pick={type:"command",kind:"pick",id:"plan:manual-carry",step:"picked",text:"컵을 들어 주세요.",choices:[],target:null,vision:null,speak:true} as const;
    phone.command({...pick,choices:[]});
    await expect.poll(()=>messages.some(raw=>JSON.parse(raw).kind==="pick")).toBe(true);
    const receipt={type:"recorded_pick_received",id:pick.id,step:pick.step,offsetMs:52};
    ws.send(JSON.stringify({...receipt,step:"unrelated"}));
    send(ws,clip,now+10,60);
    send(ws,clip,now+20,70);
    await expect.poll(()=>frames).toBe(3);
    const precedes=(carry:number,reach:number)=>phone.recordedPickPrecedes(pick.id,pick.step,"sink-walk",carry,reach);
    expect(precedes(now+10,now+20)).toBe(false);
    phone.command({...pick,kind:"go",step:"sink-walk",choices:[]});
    ws.send(JSON.stringify(receipt));
    send(ws,clip,now+30,80);
    send(ws,clip,now+40,90);
    await expect.poll(()=>frames).toBe(5);
    expect(precedes(now+10,now+40)).toBe(false);
    expect(precedes(now+30,now+40)).toBe(true);
    expect(precedes(now+40,now+30)).toBe(false);
    expect(phone.recordedPickPrecedes("other",pick.step,"sink-walk",now+30,now+40)).toBe(false);
    expect(phone.recordedPickPrecedes(pick.id,pick.step,"other-go",now+30,now+40)).toBe(false);
    phone.command({type:"command_clear",id:pick.id});
    phone.command({...pick,kind:"go",step:"sink-walk",choices:[]});
    expect(precedes(now+30,now+40)).toBe(false);
    send(ws,clip,now+50,0);
    await expect.poll(()=>frames).toBe(6);
    expect(precedes(now+30,now+40)).toBe(false);
    expect(phone.videoRun(fact)).toBeUndefined();
    ws.close();
    await expect.poll(()=>phone.ready()).toBe(false);
    expect(phone.acceptsManualActions()).toBe(false);
    const next = await connect();
    send(next,clip,Date.now());
    await expect.poll(()=>frames).toBe(7);
    expect(precedes(now+30,now+40)).toBe(false);
    expect(phone.videoRun()).toBeTruthy();
    expect(phone.videoRun()).not.toBe(first);
    expect(phone.videoRun(fact)).toBeUndefined();
    expect(phone.videoRun(phone.cameraInput("boot",now).evidence!)).toBeUndefined();
    expect(messages.filter(raw=>JSON.parse(raw).id==="plan:manual-one")).toHaveLength(1);
    next.close();
  } finally { await phone.close(); rmSync(dir,{recursive:true,force:true}); }
});

it("dispatches the learned TV decision for the active recording and revokes it when that recording disconnects", () => {
  const manual = new ManualLearning(":memory:","one","home");
  let now = 1;
  let active: string | undefined = "this-connection";
  const frames = new Set<ManualEvidence>();
  const captured = (offsetMs:number) => {
    const evidence = {medium:"video" as const,ref:"second",offsetMs};
    frames.add(evidence);
    return evidence;
  };
  const offers:string[] = [];
  const tv = new ManualTv({learning:manual,now:()=>now++,rev:()=>1,stamp:()=>undefined,
    out:()=>({push:(_topic,body)=>{if ("id" in body) offers.push(String(body.id)); return true;}}),
    videoRun:evidence=>!evidence || frames.has(evidence) ? active : undefined});
  try {
    for (const signal of ["tv_on","watching","viewer_left","viewing_area_empty","tv_off"] as const)
      manual.observe({atMs:now++,scene:"first",actor:"resident",target:"screen",signal,evidence:{medium:"external",ref:"first",offsetMs:now}},false);
    expect(manual.reflect("manual-click",manual.cursor,now++).versions.fsm).toBe(1);
    tv.power("screen","on","unknown",captured(1),now++);
    tv.viewer({device_id:"screen",signal:"watching",observed_ms:now++,rev:1},captured(2));
    tv.viewer({device_id:"screen",signal:"viewer_left",observed_ms:now++,rev:1},captured(3));
    tv.viewer({device_id:"screen",signal:"viewing_area_empty",observed_ms:now++,rev:1},captured(4));
    expect(offers).toHaveLength(1);
    const entry = manual.latest();
    expect(entry).toMatchObject({videoRun:active,observation:{evidence:{medium:"video"}},runtime:{decision:{action:"turn_off",id:offers[0]}}});
    expect(entry.live).toBeUndefined();
    expect(manual.canDispatchFrom(sourceKey(entry.observation!),active)).toBe(true);
    expect(manual.canDispatchFrom(sourceKey(entry.observation!))).toBe(false);
    const job={source:"manual_fsm",kind:"tv_off",id:offers[0]!,rev:1,target_id:"screen",goal_id:null,until_ms:now+1000} as const;
    expect(tv.permits(job,true)).toBe(true);
    active=undefined;
    expect(tv.permits(job,true)).toBe(false);
    expect(tv.recordedStamp("screen")).toBeUndefined();
  } finally { manual.close(); }
});

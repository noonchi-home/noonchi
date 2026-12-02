import { describe, expect, it, vi } from "vitest";
import { manualViewer, TvEvidencePublisher } from "../src/goal/tv-evidence.js";
import { observedPower, powerEvidence, powerInputSource } from "../src/devices/power-evidence.js";
import { cameraInput, VideoEvidence } from "../src/phone/video-evidence.js";
import { ManualTv, type LiveTvLearning } from "../src/server/home/manual-tv.js";
import type { Body } from "../src/bus/index.js";
import type { HouseholdOffer } from "../src/contract/machines.js";
import type { PowerStamp } from "../src/contract/devices.js";

const liveCamera = (at: number) => cameraInput(null, true, "live:boot", at).evidence;
const vacant = {empty:true,watch:false,seen:true,since:40,photo:60};
const event = (signal: Body<"/goal/tv_evidence">["signal"], observed_ms:number) =>
  ({device_id:"screen", signal, observed_ms, rev:3});

describe("viewer evidence and learned authority", () => {
  it("requires fresh sight of an empty viewing area even if the detector reports vacancy", () => {
    expect(manualViewer(vacant,{proof:{person_count:1}},60,70)).toBe("viewer_present");
    expect(manualViewer({...vacant,watch:true},{proof:{person_count:2}},60,70)).toBe("viewer_present");
    expect(manualViewer(vacant,{proof:{person_count:0}},71,70)).toBeNull();
    expect(manualViewer(vacant,{proof:null},60,70)).toBeNull();
    expect(manualViewer(vacant,{proof:{person_count:0}},60,70)).toBe("viewing_area_empty");
  });

  it("records a delayed viewer only for the witnessed screen and keeps vacancy behind its freshness check", () => {
    const unseen = {...vacant, seen:false, watch:false};
    const proof = {person_count:1, watching_tv:"screen"};
    expect(manualViewer(unseen, {proof}, 100, 70, "screen")).toBe("watching");
    expect(manualViewer(unseen, {proof}, 100, 70, "other")).toBeNull();
    expect(manualViewer(unseen, {proof:{...proof, person_count:2}}, 100, 70, "screen")).toBeNull();
    expect(manualViewer(vacant, {proof:{person_count:0}}, 100, 70, "screen")).toBeNull();
  });

  it("keeps explicit screen observations without acquiring ownership of a TV command", () => {
    const event: Body<"/device/changes"> = {
      id:"tv", state:{id:"tv",online:true,updatedAt:"1970-01-01T00:00:00.100Z",twin:{power:"off"},matter:{},
        vision:{applied:true, at:"1970-01-01T00:00:00.090Z", twin:{power:"off"}, evidence:{power:{seenAt:80,explicit:true}}}},
      note:{source:"video", power:{power:null,generation:2,command_id:null}},
    };
    expect(observedPower(event)).toEqual({power:"off", source:"video", status:"observed", observed:80, commandId:null});
    expect(observedPower({ ...event, state:{...event.state, vision:{...event.state.vision!, evidence:{}}} })).toBeNull();
    const {vision: _vision, ...cameraReadback} = event.state;
    expect(observedPower({...event, state:cameraReadback, note:{source:"video",power:{power:"off",command_id:"old-request",generation:2}}}))
      .toMatchObject({status:"observed",commandId:null});
  });

  it("keeps a delayed recording distinct from a live readback even when its original is unavailable", () => {
    const frames = new VideoEvidence("");
    frames.mark(80);
    const cameraAt = (at: number) => cameraInput(frames, true, "live:boot", at);
    const event: Body<"/device/changes"> = {id:"tv", state:{id:"tv",online:true,updatedAt:new Date(90).toISOString(),
      twin:{power:"on"},matter:{},vision:{applied:true,at:new Date(90).toISOString(),twin:{power:"on"},evidence:{power:{seenAt:80,explicit:true}}}},
      note:{source:"camera",power:{power:"on",generation:1,command_id:null}}};
    event.note.source = powerInputSource(event.state, "camera", cameraAt);
    expect(event.note.source).toBe("video");
    const fact = observedPower(event)!;
    expect(fact).toMatchObject({status:"observed",observed:80,commandId:null});
    expect(powerEvidence(fact,"live:boot",cameraAt)).toBeNull();
    expect(powerEvidence(fact,"live:boot",at => cameraInput(null,true,"live:boot",at))).toBeNull();
    expect(cameraAt(90)).toEqual({source:"camera",evidence:{medium:"phone",ref:"live:boot",offsetMs:90}});
  });

  it("emits distinct watching, departure and vacancy exactly once", () => {
    const send = vi.fn();
    const feed = new TvEvidencePublisher(send);
    feed.sample("screen","viewer_present",2,null,3);
    feed.sample("screen","viewing_area_empty",7,5,3);
    feed.sample("screen","watching",10,null,3);
    feed.sample("screen","viewing_area_empty",60,40,3);
    feed.sample("screen","viewing_area_empty",60,40,3);
    expect(send.mock.calls.map(([e])=>[e.signal,e.observed_ms])).toEqual([
      ["viewer_present",2],["viewing_area_empty",7],["watching",10],["viewer_left",40],["viewing_area_empty",60],
    ]);
  });

  it("ignores duplicate or out-of-order captures and separates watching and departure by recording", () => {
    const send = vi.fn();
    const feed = new TvEvidencePublisher(send);
    feed.sample("screen","watching",20,null,1,"first");
    feed.sample("screen","watching",25,null,1,"first");
    feed.sample("screen","viewing_area_empty",24,21,1,"first");
    feed.sample("screen","viewer_present",25,null,1,"first");
    feed.sample("screen","watching",30,null,1,"second");
    feed.sample("screen","viewing_area_empty",40,35,1,"third");
    feed.sample("screen","watching",45,null,1,"third");
    feed.sample("screen","watching",55,null,1,"third");
    feed.sample("screen","viewing_area_empty",70,50,1,"third");
    expect(send.mock.calls.map(([e]) => [e.signal,e.observed_ms])).toEqual([
      ["watching",20], ["watching",30], ["viewing_area_empty",40], ["watching",45], ["viewing_area_empty",70],
    ]);
  });

  it("TV가 켜짐으로 확인되기 전에 보낸 시청은 켜짐 확인 뒤 다음 시청 사진에서 한 번 더 보낸다(같은 원본만)", () => {
    const send=vi.fn(), feed=new TvEvidencePublisher(send);
    const sample=(at:number)=>feed.sample("tv","watching",at,null,1,"movie");
    sample(100);
    sample(150);
    feed.screenOn("tv",160,"other");
    sample(170);
    feed.screenOn("tv",180,"movie");
    sample(190);
    sample(200);
    expect(send.mock.calls.map(([e])=>[e.signal,e.observed_ms])).toEqual([["watching",100],["watching",190]]);
  });

  it("requires fresh watching after the registered screen goes dark", () => {
    const send=vi.fn(), feed=new TvEvidencePublisher(send);
    const sample=(signal:"watching"|"viewing_area_empty", at:number, since:number|null=null)=>feed.sample("tv",signal,at,since,1,"movie");
    sample("watching",100);
    feed.screenOff("tv",200,"movie");
    sample("watching",150);
    sample("viewing_area_empty",240,210);
    sample("watching",270);
    feed.screenOff("tv",260,"movie");
    feed.screenOff("tv",280,"other");
    sample("watching",290);
    feed.screenOff("tv",300,"movie");
    sample("watching",310);
    sample("viewing_area_empty",400,340);
    expect(send.mock.calls.map(([e])=>[e.signal,e.observed_ms])).toEqual([
      ["watching",100],["viewing_area_empty",240],["watching",270],["watching",310],["viewer_left",340],["viewing_area_empty",400],
    ]);
  });

  function house(learned:boolean, power:"on"|"off"="on", source:"device"|"simulated"="device") {
    type Observation = Parameters<LiveTvLearning["observe"]>[0];
    const inputs:Observation[] = [];
    let decision: {id:string; action:string; target:string} | null = null;
    const claimed = new Set<string>();
    const learning:LiveTvLearning = {
      session:"one", get cursor(){return inputs.length;}, latest:()=>({runtime:{decision}}),
      claimDispatch(id){ if (claimed.has(id)) return false; claimed.add(id); return true; },
      observe(input) {
        inputs.push(input);
        decision = learned && input.signal === "viewing_area_empty" ? {id:"off-1",action:"turn_off",target:"screen"} : null;
        return {seq:inputs.length,runtime:{decision}, ...(input.evidence.medium === "phone" || input.evidence.medium === "device" ? {live:true} : {})};
      },
    };
    const stamp:PowerStamp = {power,generation:10,command_id:null};
    const push = vi.fn(() => true);
    const feed = new ManualTv({learning,now:()=>100,rev:()=>3,stamp:()=>stamp,out:()=>({push})});
    feed.power("screen",power,"device",{ref:"live:boot",offsetMs:2,medium:source},2);
    feed.viewer(event("watching",20),liveCamera(20));
    feed.viewer(event("viewer_left",40),liveCamera(40));
    return {feed, push, inputs, stamp};
  }

  it("records an empty FSM, and never actuates from video, a simulated state or an already-off screen", () => {
    for (const h of [house(false), house(true,"off"), house(true,"on","simulated")]) {
      h.feed.viewer(event("viewing_area_empty",60),liveCamera(60));
      expect(h.inputs.at(-1)?.signal).toBe("viewing_area_empty");
      expect(h.push).not.toHaveBeenCalled();
    }
    const h=house(true);
    h.feed.viewer(event("viewing_area_empty",60),{medium:"video",ref:"sha256:original",offsetMs:120});
    expect(h.inputs.at(-1)?.evidence).toEqual({medium:"video",ref:"sha256:original",offsetMs:120});
    const count=h.inputs.length;
    h.feed.viewer(event("watching",80),null);
    expect(h.inputs).toHaveLength(count);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("grants only once, rechecks power generation, and cancels on another viewer", () => {
    const h=house(true);
    h.feed.viewer(event("viewing_area_empty",60),liveCamera(60));
    h.feed.viewer(event("viewing_area_empty",61),liveCamera(61));
    expect(h.push).toHaveBeenCalledTimes(1);
    const offer:HouseholdOffer = {kind:"tv_off",source:"manual_fsm",id:"off-1",rev:3,until_ms:12000,target_id:"screen",goal_id:null};
    expect(h.feed.permits(offer,true)).toBe(true);
    expect(h.feed.permits(offer,false)).toBe(false);
    h.stamp.generation++;
    expect(h.feed.permits(offer,true)).toBe(false);
    h.feed.viewer(event("viewer_present",62),liveCamera(62));
    expect(h.push).toHaveBeenLastCalledWith("/brain/tv_intent",{op:"withdraw",id:"off-1",rev:3});
    const count=h.inputs.length;
    h.feed.viewer(event("viewing_area_empty",50),liveCamera(50));
    expect(h.inputs).toHaveLength(count);
    expect(h.feed.permits(offer,true)).toBe(false);
  });
});

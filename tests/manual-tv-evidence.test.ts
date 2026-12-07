import { describe, expect, it, vi } from "vitest";
import { manualViewer, TvEvidencePublisher } from "../src/goal/tv-evidence.js";
import { observedPower, powerEvidence, powerInputSource } from "../src/devices/power-evidence.js";
import { cameraInput, VideoEvidence } from "../src/phone/video-evidence.js";
import type { Body } from "../src/bus/index.js";
import { HomeTrace } from "../src/server/home/trace.js";

const vacant = {empty:true,watch:false,seen:true,since:40,photo:60};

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
    const trace = new HomeTrace("b:h", () => 100, () => {});
    const feed = new TvEvidencePublisher(event => { send(event); trace.tvEvidence(event); });
    feed.sample("screen","viewer_present",2,null,3);
    feed.sample("screen","viewing_area_empty",7,5,3);
    feed.sample("screen","watching",10,null,3);
    feed.sample("screen","viewing_area_empty",60,40,3);
    feed.sample("screen","viewing_area_empty",60,40,3);
    expect(send.mock.calls.map(([e])=>[e.signal,e.observed_ms])).toEqual([
      ["viewer_present",2],["viewing_area_empty",7],["watching",10],["viewer_left",40],["viewing_area_empty",60],
    ]);
    expect(trace.snapshot().rows.map(row => [row.event, row.started_ms, row.output])).toEqual([
      ["tv_evidence", 2, "시청 자리 사람 있음"], ["tv_evidence", 7, "시청 자리 비어 있음"], ["tv_evidence", 10, "TV 시청 확인"],
      ["tv_evidence", 40, "자리 떠남"], ["tv_evidence", 60, "시청 자리 비어 있음"],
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
});

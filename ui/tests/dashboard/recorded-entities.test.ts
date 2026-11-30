import { expect, it } from "vitest";
import type { ManualEntry, ManualObservation } from "../../../src/contract/manual-learning";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { recordedEntities } from "../../src/dashboard/recorded-entities";
import { sessionTimeline } from "../../src/dashboard/manual-timeline";

const ref="ce".repeat(32);
const other="18".repeat(32);
const url="/api/manual-learning/video/"+ref+".mp4";
const pose={position:[5,9] as [number,number],height_m:1.4,pitch_deg:0,yaw_deg:90};
function entry(seq:number, offset:number, signal:ManualObservation["signal"], actor:ManualObservation["actor"], target="tv",source=ref):ManualEntry {
  return {seq,atMs:1000+offset,versions:{fsm:0,policy:0},runtime:{current:null,timer:null,tv:null,cup:null,decision:null},observation:{
    atMs:1000+offset,scene:"연속",actor,signal,target,evidence:{ref:"sha256:"+source,offsetMs:offset,medium:"external"}}};
}
function row(id:number, fields:Partial<StoredNodeDelivery>={}):StoredNodeDelivery {
  return {id,event:"node_delivery",session:"one",seq:6,from:"perception",to:"world",topic:"/perception/scene",
    message:"장면",issued_ms:1200,received_ms:1250,observed_ms:1200,recording:{ref,offsetMs:200},...fields};
}
const entries=[
  entry(1,10,"cup_in_sink","performer","cup"),entry(2,20,"tv_on","unknown"),
  entry(3,100,"watching","resident"),entry(4,160,"viewer_left","resident"),
  entry(5,180,"viewing_area_empty","unknown"),entry(6,300,"tv_off","unknown"),
];
const snapshot={session:"one",entries,seq:6};
const frame=(seconds:number,events:StoredNodeDelivery[]=[]) => recordedEntities(snapshot,events,{url,seconds});
it("shows the cup leaving the table and reaching the sink without assigning its carrier a position",()=>{
  const steps = [entry(1,100,"cup_on_table","unknown","cup"),entry(2,200,"cup_carried","performer","cup"),entry(3,300,"cup_in_sink","performer","cup")];
  const at = (seconds:number) => recordedEntities({session:"one",entries:steps,seq:3},[],{url,seconds}).entities;
  expect(at(.19).find(e=>e.id==="cup")?.spot).toEqual({object:"table"});
  expect(at(.20).find(e=>e.id==="cup")).toBeUndefined();
  expect(at(.25)).toEqual([{id:"cup-last-place",label:"컵 이동 중 · 식탁에서 출발",spot:{object:"table"}}]);
  expect(at(.30)).toEqual([{id:"cup",label:"싱크대 · 컵",spot:{object:"sink"}}]);
  expect(at(.30).some(e=>e.id==="cup-last-place")).toBe(false);
});
it("places the viewer in the observed zone, then leaves the empty seat and cup on the map",()=>{
  const seated=frame(.12).entities;
  expect(seated.find(e=>e.id==="resident")?.spot).toEqual({zone:"sofa_watch"});
  const empty=frame(.2).entities;
  expect(empty.find(e=>e.id==="resident")).toBeUndefined();
  expect(empty.find(e=>e.id==="seat")).toMatchObject({label:"빈 시청 자리",spot:{zone:"sofa_watch"}});
  expect(empty.find(e=>e.id==="cup")?.spot).toEqual({object:"sink"});
  expect(empty.map(e=>e.id)).toEqual(["tv","seat","cup"]);
  expect(frame(.299).power?.value).toBe("on");
  expect(frame(.3).power?.value).toBe("off");
});

it("moves the tracked cup and focus on the matching World receipt while the FSM still has its earlier carry", () => {
  const entries = [entry(1,100,"cup_on_table","unknown","cup_1"),entry(2,200,"cup_carried_by_resident","resident","cup_1")]
    .map(e => ({...e,videoRun:"take-3"}));
  const place = {value:"in_sink",ref,offsetMs:260,at_ms:1260,videoRun:"take-3"};
  const object = {id:"cup_1",cls:"cup",position:null,surface:null,surface_label:null,status:"present",place} as const;
  const spatial = {person:{visible:false,position:null,room_label:null},objects:[object]};
  const world = row(3,{seq:2,topic:"/world/state",from:"world",to:"brain",observed_ms:1280,received_ms:1290,
    recording:{ref,offsetMs:280},spatial});
  const at = (events:StoredNodeDelivery[], seconds:number|null=.3) => recordedEntities({session:"one",seq:2,entries},events,
    seconds===null ? null : {url,seconds});
  const changed = (fields:Partial<typeof place>) => ({...world,spatial:{...spatial,objects:[{...object,place:{...place,...fields}}]}});
  expect(at([world],.279).focus.map(e=>e.spot)).toEqual([{object:"table"}]);
  for (const seconds of [.28,null]) {
    const result=at([world],seconds);
    expect(result.focus).toEqual([{id:"cup",label:"싱크대 · 컵",spot:{object:"sink"}}]);
    expect(result.entities.some(e=>e.id==="resident" || e.id==="cup-last-place")).toBe(false);
  }
  const localized = {...world,spatial:{...spatial,objects:[{...object,position:[3,.7,1] as [number,number,number]}]}};
  expect(at([localized]).entities.map(e=>e.id)).toEqual(["cup"]);
  for (const event of [changed({ref:other}),changed({videoRun:"prior"}),changed({offsetMs:190}),changed({offsetMs:310}),
    {...world,session:"prior"},{...world,spatial:{...spatial,objects:[{...object,id:"cup_2"}]}},
    {...world,spatial:{...spatial,objects:[{...object,place:undefined}]}}]) {
    expect(at([event]).focus.map(e=>e.spot)).toEqual([{object:"table"}]);
  }
  for (const status of ["gone","out_of_view"] as const) {
    const gone={...world,id:4,spatial:{...spatial,objects:[{...object,status}]}};
    expect(at([world,gone]).entities.some(e=>e.id==="cup")).toBe(false);
  }
  expect(at([world,changed({value:"in_hand"})]).entities.some(e=>e.id==="cup")).toBe(false);
  const grounded={...entry(3,265,"cup_in_sink","unknown","cup_1"),videoRun:"take-3"};
  const gone={...world,spatial:{...spatial,objects:[{...object,status:"gone" as const,gone:{...place,at_ms:1275,offsetMs:275}}]}};
  const visible=(event:StoredNodeDelivery,after:ManualEntry) => recordedEntities({session:"one",seq:after.seq,entries:[...entries,after]},[event],{url,seconds:.31});
  expect(visible(gone,grounded).entities.some(e=>e.id==="cup")).toBe(false);
  const recovered={...entry(4,290,"cup_on_table","unknown","cup_1"),videoRun:"take-3"};
  expect(visible(gone,recovered).focus.map(e=>e.spot)).toEqual([{object:"table"}]);
  const phone = entry(1,200,"cup_carried","performer","cup_1");
  phone.observation!.evidence = {ref:"live:boot",offsetMs:1200,medium:"phone"};
  const live = (ref:string) => {
    const place={value:"in_sink",ref,offsetMs:1260,at_ms:1260};
    const event={...world,seq:1,recording:null,spatial:{...spatial,objects:[{...object,place}]}};
    return recordedEntities({session:"one",entries:[phone],seq:1},[event],null);
  };
  expect(live("live:boot").focus.map(e=>e.spot)).toEqual([{object:"sink"}]);
  expect(live("live:old-boot").focus).toEqual([]);
  for (const signal of ["cup_carried","cup_missing_on_return"] as const) {
    const later={...entry(3,290,signal,"unknown","cup_1"),videoRun:"take-3"};
    const result=recordedEntities({session:"one",entries:[...entries,later],seq:3},[world],{url,seconds:.31});
    expect(result.focus.some(e=>"object" in e.spot && e.spot.object==="sink")).toBe(false);
  }
});

it("ends watching at that TV's observed source time without locating the viewer after switch-off", () => {
  const rows = [entry(1, 100, "watching", "resident"), entry(2, 170, "tv_off", "resident", "other-tv"),
    entry(3, 300, "tv_off", "resident"), entry(4, 390, "tv_on", "unknown"), entry(5, 500, "watching", "resident")];
  const at = (seconds: number, events: StoredNodeDelivery[] = []) =>
    recordedEntities({session:"one",seq:5,entries:rows},events,{url,seconds}).entities;
  const marker = (seconds: number) => at(seconds).find(e => "zone" in e.spot);
  expect(marker(.299)).toMatchObject({id:"resident",label:"TV 시청 중"});
  expect(marker(.3)).toMatchObject({id:"seat",label:"시청 종료 · 자리 미확인"});
  expect(marker(.4)).toEqual(marker(.3));
  expect(marker(.5)).toMatchObject({id:"resident",label:"TV 시청 중"});
  const direct = row(1,{seq:3,topic:"/device/changes",device_id:"tv",power:"off",recording:{ref,offsetMs:210}});
  expect(at(.209,[direct]).find(e => e.id==="resident")).toBeDefined();
  expect(at(.21,[direct]).find(e => e.id==="seat")?.label).toBe("시청 종료 · 자리 미확인");
  expect(at(.21,[{...direct,recording:{ref:other,offsetMs:210}}]).find(e => e.id==="resident")).toBeDefined();
  const late = [{...rows[2]!,seq:1,videoRun:"take-1"},{...rows[0]!,seq:2,videoRun:"take-1"}];
  expect(recordedEntities({session:"one",seq:2,entries:late},[],{url,seconds:.31}).entities)
    .toContainEqual({id:"seat",label:"시청 종료 · 자리 미확인",spot:{zone:"sofa_watch"}});
});

it("frames the current activity while older confirmed facts remain in the monitor", () => {
  const rows = [
    entry(1, 100, "cup_on_table", "unknown", "cup"),
    entry(2, 200, "watching", "resident"),
    entry(3, 300, "cup_empty", "unknown", "cup"),
    entry(4, 400, "cup_carried", "performer", "cup"),
    entry(5, 500, "cup_in_sink", "performer", "cup"),
    entry(6, 600, "viewing_area_empty", "unknown"),
    entry(7, 700, "tv_off", "unknown"),
  ];
  const at = (seconds: number) => recordedEntities({session:"one",seq:7,entries:rows}, [], {url,seconds});
  const spots = (seconds: number) => at(seconds).focus.map(e => e.spot);
  const tvAndSeat = [{zone:"sofa_watch"}, {object:"tv"}];
  expect(spots(.09)).toEqual([]);
  expect(spots(.15)).toEqual([{object:"table"}]);
  expect(spots(.25)).toEqual(tvAndSeat);
  expect(spots(.35)).toEqual([{object:"table"}]);
  expect(spots(.45)).toEqual([{object:"table"}]);
  expect(spots(.55)).toEqual([{object:"sink"}]);
  expect(spots(.65)).toEqual(tvAndSeat);
  expect(spots(.75)).toEqual(tvAndSeat);
  expect(at(.75).entities.find(e => e.id === "cup")?.spot).toEqual({object:"sink"});
});
it("replays frame-tagged world and camera samples in media order, keeping other recordings and future frames out",()=>{
  const camera=row(1,{camera:pose,camera_source:"video"});
  const world=row(2,{topic:"/world/state",spatial:{person:{visible:true,position:[2,3],room_label:"거실"},objects:[]}});
  const late=row(3,{camera:null,recording:{ref,offsetMs:90}});
  const cross=row(4,{camera:null,recording:{ref:other,offsetMs:210}});
  const future=row(5,{camera:null,recording:{ref,offsetMs:280}});
  const movedPose={position:[7,6] as [number,number],height_m:1.3,pitch_deg:-15,yaw_deg:32};
  const moved=row(8,{camera:movedPose,camera_source:"video",recording:{ref,offsetMs:240}});
  const events=[moved,camera,world,late,cross,future];
  const {entities}=frame(.23,events);
  expect(frame(.23,events).camera).toEqual(pose);
  expect(frame(.24,events).camera).toEqual(movedPose);
  expect(entities.map(e=>e.id)).not.toContain("camera");
  expect(entities.find(e=>e.id==="robot")).toBeUndefined();
  const localized=row(7,{camera:pose,camera_source:"localized",recording:null});
  const live=recordedEntities(snapshot,[{...localized,received_ms:1500,observed_ms:1500}],null);
  expect(live.entities.find(e=>e.id==="robot")).toMatchObject({spot:{position:[5,9]},label:"로봇"});
  expect(entities.find(e=>e.id==="detection")?.spot).toEqual({position:[2,3]});
  const outside=row(6,{topic:"/world/state",spatial:{person:{visible:true,position:[12,.016],room_label:null},objects:[]}});
  expect(frame(.23,[outside]).entities.find(e=>e.id==="detection")).toBeUndefined();
  expect(frame(.23,[{...camera,camera_source:"estimated"}]).camera).toBeNull();
  expect(frame(.3,events).camera).toBeNull();
  const [start,point]=sessionTimeline([], [world]);
  expect(start?.key).toBe("start"); expect(point?.recording).toEqual({url,seconds:.2});
  expect(recordedEntities(snapshot,[camera],{url:url.replace(ref,other),seconds:.3}).entities.some(e=>e.id==="tv")).toBe(false);
});
it("uses the observed TV power on the map even when a device receives a command",()=>{
  const request=row(1,{from:"act",to:"devices",topic:"/device/command",recording:undefined,device_id:"tv",command_id:"off",message:"TV 끄기 요청"});
  const result=row(2,{from:"devices",to:"act",topic:"/device/result",device_id:"tv",command_id:"off",status:"unknown"});
  const {power,entities}=frame(.25,[request,result]);
  expect(power?.value).toBe("on");
  expect(entities.map(e=>e.id)).not.toContain("command");
  expect(entities.find(e=>e.id==="tv")?.label).toBe("TV 켜짐");
  const off=row(3,{topic:"/device/changes",device_id:"tv",power:"off",status:"confirmed"});
  expect(frame(.25,[request,result,off]).entities.find(e=>e.id==="tv")?.label).toBe("TV 꺼짐");
});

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
it("shows the carrier between the last observed table position and arrival at the sink",()=>{
  const steps = [entry(1,100,"cup_on_table","unknown","cup"),entry(2,200,"cup_carried","performer","cup"),entry(3,300,"cup_in_sink","performer","cup")];
  const at = (seconds:number) => recordedEntities({session:"one",entries:steps,seq:3},[],{url,seconds}).entities;
  expect(at(.19).find(e=>e.id==="cup")?.spot).toEqual({object:"table"});
  expect(at(.20).find(e=>e.id==="cup")).toMatchObject({label:"컵 · 시연자 운반 중",spot:undefined});
  expect(at(.25).find(e=>e.id==="cup-last-place")).toMatchObject({label:"컵 마지막 확인 위치 · 식탁",spot:{object:"table"}});
  expect(at(.25).find(e=>e.id==="performer")?.label).toBe("시연자 · 컵을 들고 이동");
  expect(at(.30).find(e=>e.id==="cup")?.spot).toEqual({object:"sink"});
  expect(at(.30).some(e=>e.id==="cup-last-place")).toBe(false);
});
it("places the viewer in the observed zone, then leaves the empty seat and the performer's earlier cup placement on the map",()=>{
  const seated=frame(.12).entities;
  expect(seated.find(e=>e.id==="resident")?.spot).toEqual({zone:"sofa_watch"});
  const empty=frame(.2).entities;
  expect(empty.find(e=>e.id==="resident")).toMatchObject({detail:"이후 위치 미확인",spot:undefined});
  expect(empty.find(e=>e.id==="seat")).toMatchObject({label:"시청 자리 · 비어 있음",spot:{zone:"sofa_watch"}});
  expect(empty.find(e=>e.id==="cup")?.spot).toEqual({object:"sink"});
  expect(empty.find(e=>e.id==="performer")?.spot).toEqual({object:"sink"});
  expect(empty.find(e=>e.id==="robot")).toMatchObject({detail:"위치 미측정"});
  expect(frame(.299).power?.value).toBe("on");
  expect(frame(.3).power?.value).toBe("off");
  expect(frame(.3).entities.find(e=>e.id==="command")?.label).toContain("0건");
});
it("replays frame-tagged world and camera samples in media order, keeping other recordings and future frames out",()=>{
  const camera=row(1,{camera:pose,camera_source:"video"});
  const world=row(2,{topic:"/world/state",spatial:{person:{visible:true,position:[2,3],room_label:"거실"},objects:[]}});
  const late=row(3,{camera:null,recording:{ref,offsetMs:90}});
  const cross=row(4,{camera:null,recording:{ref:other,offsetMs:210}});
  const future=row(5,{camera:null,recording:{ref,offsetMs:280}});
  const events=[camera,world,late,cross,future];
  const {entities}=frame(.23,events);
  expect(entities.find(e=>e.id==="camera")).toMatchObject({label:"폰 · 재생 설정 위치",spot:{position:[5,9]}});
  expect(entities.find(e=>e.id==="robot")?.spot).toBeUndefined();
  const localized=row(7,{camera:pose,camera_source:"localized",recording:null});
  const live=recordedEntities(snapshot,[{...localized,received_ms:1500,observed_ms:1500}],null);
  expect(live.entities.find(e=>e.id==="robot")).toMatchObject({spot:{position:[5,9]},detail:"폰으로 확인한 로봇 시점"});
  expect(entities.find(e=>e.id==="detection")?.spot).toEqual({position:[2,3]});
  const outside=row(6,{topic:"/world/state",spatial:{person:{visible:true,position:[12,.016],room_label:null},objects:[]}});
  expect(frame(.23,[outside]).entities.find(e=>e.id==="detection")).toMatchObject({label:"사람 감지 · 위치 미확인",spot:undefined});
  expect(frame(.3,events).camera).toBeNull();
  const [start,point]=sessionTimeline([], [world]);
  expect(start?.key).toBe("start"); expect(point?.recording).toEqual({url,seconds:.2});
  expect(recordedEntities(snapshot,[camera],{url:url.replace(ref,other),seconds:.3}).entities.some(e=>e.id==="tv")).toBe(false);
});
it("shows a matched device receipt at the TV without turning a command into an observed power change",()=>{
  const request=row(1,{from:"act",to:"devices",topic:"/device/command",recording:undefined,device_id:"tv",command_id:"off",message:"TV 끄기 요청"});
  const result=row(2,{from:"devices",to:"act",topic:"/device/result",device_id:"tv",command_id:"off",status:"unknown"});
  const {power,entities}=frame(.25,[request,result]);
  expect(power?.value).toBe("on");
  expect(entities.find(e=>e.id==="command")).toMatchObject({label:"TV 끄기 요청 · 기기 노드 수신",spot:{object:"tv"},detail:"결과 미확인"});
});

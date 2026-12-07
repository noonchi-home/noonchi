import {describe,it,expect} from "vitest";
import {NO_VIEWER_MS,TvWatch,WATCH_HOLD_MS,YOLO_NO_VIEWER_MS,viewerAt,type TvOfferNote} from "../src/goal/tv-watch.js";
import type {GoalIntent,Trigger,TriggerFact} from "../src/contract/machines.js";
import type {TriggerFacts} from "../src/goal/triggers.js";
import {MemoryHub,SignalHub,describeDevice} from "../src/devices/index.js";
import {Policy} from "../src/agent/index.js";
import {deviceRunner} from "../src/act/devices.js";

const spec={...describeDevice("tv",{power:["off","on"]})!,id:"screen",label:"TV",room:"room",roomLabel:"방",twinType:"tv",twinAttrs:{power:["off","on"]}};
function rig(){
  const offers:GoalIntent[]=[];
  const tv=new TvWatch(x=>offers.push(x));
  let generation=0;
  const note=(power:"on"|"off",command_id:string|null=null)=>tv.observe("screen",{power,generation,command_id});
  note("on");
  const tick=(now:number,empty:boolean,watch=false,seen=true,photo=now)=>tv.tick("screen",{empty,watch,photo,seen,since:null},3,now);
  const jobs=()=>offers.filter(x=>x.op==="offer");
  const result=(id:string,at:number,kind:"on"|"off")=>tv.result({id,at_ms:at,target_id:"screen",evidence_rev:3,outcome:"applied",command_id:id,expected_power:kind});
  return {tv,tick,note,jobs,result,manual:()=>{generation++;note("off");}};
}
describe("TV viewer and power ownership",()=>{
  it("withdraws a legacy off offer when a learned TV-off policy takes authority", () => {
    const requests: GoalIntent[] = [];
    let learned = false;
    const tv = new TvWatch(intent => requests.push(intent), { offHeld: () => learned });
    const powered = { power: "on", generation: 4, command_id: null } as const;
    const empty = { empty: true, watch: false, seen: true, photo: 3000, since: 1000 };
    tv.observe("screen", powered);
    tv.tick("screen", empty, 7, 3000);
    const offer = requests[0]!;
    expect(offer.op).toBe("offer");
    if (offer.op !== "offer") throw Error("Expected a legacy off offer");
    learned = true;
    expect(tv.permits(offer, empty, powered, 3100)).toBe(false);
    tv.tick("screen", empty, 7, 3100);
    expect(requests).toEqual([offer, { op: "withdraw", id: offer.id, rev: 7 }]);
  });
  it.each([true,false])("성공과 전원 확인 순서가 달라도 우리가 끈 TV만 다시 켠다 (%s)",echoFirst=>{
    const r=rig();r.tick(0,false,true);r.tick(2000,false);r.tick(4000,false,true);
    expect(r.jobs()).toHaveLength(0);
    r.tick(6000,false);r.tick(8000,false);r.tick(10000,true);r.tick(10250,true);
    const off=r.jobs()[0]!;
    expect(r.jobs().map(x=>x.kind)).toEqual(["tv_off"]);
    if(echoFirst) r.note("off",off.id); else r.result(off.id,10001,"off");
    r.tick(10500,false,true);expect(r.jobs()).toHaveLength(1);
    if(echoFirst) r.result(off.id,10001,"off"); else r.note("off",off.id);
    r.tick(12000,false,true);r.tick(12250,false,true);
    expect(r.jobs().map(x=>x.kind)).toEqual(["tv_off","tv_on"]);
  });
  it("수동 끄기 뒤 늦은 성공·중복 답은 켜기 권한을 주지 않는다",()=>{
    const r=rig();r.tick(4000,true);const off=r.jobs()[0]!;
    r.manual();r.note("off",off.id);r.result(off.id,4010,"off");r.result(off.id,4010,"off");
    r.tick(6000,false,true);expect(r.jobs()).toHaveLength(1);
  });
  it.each(["failed","timeout"])("실패한 요청의 늦은 성공은 다른 TV나 새 시청에 쓰이지 않는다 (%s)",outcome=>{
    const r=rig();r.tick(4000,true);const off=r.jobs()[0]!;
    if (outcome==="failed") r.tv.result({id:off.id,target_id:"screen",evidence_rev:3,at_ms:4200,outcome:"failed"});
    else r.tick(off.until_ms,true);
    const late=off.until_ms+1;
    r.note("off",off.id);r.result(off.id,late,"off");r.tick(late+2000,false,true);
    r.tv.observe("other",{generation:0,power:"off",command_id:off.id});
    r.tv.tick("other",{empty:false,watch:true,photo:late+2000,seen:true,since:null},4,late+2000);
    expect(r.jobs()).toHaveLength(1);
  });
  it("실제 정책·허브에서 확인된 자동 변경과 같은 값 수동 요청을 구분한다",async()=>{
    const hub=new SignalHub(new MemoryHub([spec]));
    const intents: string[]=[];
    hub.onPowerIntent=(_id,power,command)=>intents.push(power+" "+(command??"manual"));
    const unsubscribe=hub.subscribe(()=>{});
    try {
      await hub.command("screen",{type:"on"});
      const first=hub.powerStamp("screen")!;
      const run=deviceRunner(hub,new Policy());
      await run.run("turn_off","screen",{},()=>true,"auto1");
      expect(hub.get("screen")?.twin.power).toBe("off");
      expect(hub.powerStamp("screen")).toMatchObject({generation:first.generation,power:"off",command_id:"auto1"});
      await new Policy().guard(hub,"screen",{type:"off"});
      expect(hub.powerStamp("screen")).toMatchObject({generation:first.generation+1,command_id:null});
      expect(intents).toEqual(["on manual","off auto1","off manual"]);
    } finally {unsubscribe();await hub.stop();}
  });
});

// 시청자가 떠난 때부터 5초 안에 끈다. 빈 자리는 2초, TV 규칙이 지켜보는 동안 VLM 사진은 1초 간격.
describe("TV 규칙: 빈 자리 2초와 지켜보는 동안",()=>{
  const facts=(empty:TriggerFact["value"],asked:Trigger[]):TriggerFacts=>({
    photoValidUntil:5000,tvRooms:new Map([["screen","room"]]),
    read:t=>{asked.push(t);return {value:t.kind==="noViewer"?empty:false,observed_ms:3000,rev:3};},
    mealSeated:{value:"unknown",observed_ms:null,rev:null},observes:()=>false,seesNobody:()=>false,trail:[],
  });
  it("빈 자리는 2초 이어진 사진으로 읽고, 시청 구역이 지금 사진에 보이는지 함께 낸다",()=>{
    const asked:Trigger[]=[];
    expect(NO_VIEWER_MS).toBe(2000);
    expect(viewerAt(facts(true,asked),"screen",4000)).toEqual({empty:true,watch:false,photo:3000,seen:true,since:null});
    expect(asked[0]).toEqual({kind:"noViewer",room:"room",ms:2000});
    expect(viewerAt(facts(false,asked),"screen",4000)).toMatchObject({empty:false,seen:true});
    expect(viewerAt(facts("unknown",asked),"screen",4000)).toMatchObject({empty:false,seen:false});
    expect(viewerAt(facts(true,asked),"screen",5001)).toMatchObject({empty:false,seen:false});
  });
  it("빈 자리 시작 시각(since): 사진 근거는 그 방 시청자 부재가 시작된 사진의 촬영 시각, YOLO 근거는 못 본 구간의 시작이다",()=>{
    const asked:Trigger[]=[];
    expect(viewerAt({...facts(true,asked),vacant:new Map([["room",1200]])},"screen",4000)).toEqual({empty:true,watch:false,photo:3000,seen:true,since:1200});
    const yolo:TriggerFacts={...facts(false,asked),yoloVacant:(room,ms)=>room==="room" && ms===YOLO_NO_VIEWER_MS ? {frame:3600,since:1100} : null};
    expect(viewerAt(yolo,"screen",4000)).toEqual({empty:true,watch:false,photo:3600,seen:true,by:"yolo",since:1100});
  });
  it("끄기 요청을 낼 때 쓴 근거(빈 자리 시작·근거 종류·켜짐 도장)를 한 번 알린다. 켜기와 근거를 모르는 끄기는 알리지 않는다",()=>{
    const notes:TvOfferNote[]=[];
    const w=new TvWatch(()=>{},{note:(n)=>notes.push(n)});
    w.observe("tv",{power:"on",generation:1,command_id:null});
    w.tick("tv",{empty:true,watch:false,photo:5000,seen:true,by:"yolo",since:2400},7,5100);
    w.tick("tv",{empty:true,watch:false,photo:5250,seen:true,by:"yolo",since:2400},7,5350);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({by:"yolo",since:2400,at:5000,stamp:{power:"on",generation:1,command_id:null},offer:{kind:"tv_off",id:"tv:1",target_id:"tv"}});
    const photo:TvOfferNote[]=[];
    const p=new TvWatch(()=>{},{note:(n)=>photo.push(n)});
    p.observe("tv",{power:"on",generation:1,command_id:null});
    p.tick("tv",{empty:true,watch:false,photo:5000,seen:true,since:null},7,5100);
    expect(photo).toEqual([]);
    const q=new TvWatch(()=>{},{note:(n)=>photo.push(n)});
    q.observe("tv",{power:"on",generation:1,command_id:null});
    q.tick("tv",{empty:true,watch:false,photo:5000,seen:true,since:3000},7,5100);
    expect(photo).toMatchObject([{by:"photo",since:3000,at:5000}]);
  });
  it("시청 구역이 보이고 TV가 켜져 있거나 우리가 끈 TV일 때만 지켜본다",()=>{
    const r=rig();
    expect(r.tv.watching()).toBe(false);
    r.tick(0,false,true);
    expect(r.tv.watching()).toBe(true);
    // 사진 한 장이 처리 한도로 빠지거나 답이 늦어 유효한 사진이 잠깐 없어도, 시청 구역을 본 사진의 촬영 시각부터 WATCH_HOLD_MS 동안은 1초 간격을 지킨다
    r.tick(1000,false,false,false);
    expect(r.tv.watching()).toBe(true);
    // 같은 사진(촬영 0)을 다시 평가해도 지키는 시간은 늘지 않는다
    r.tick(2500,false,true,true,0);
    r.tick(WATCH_HOLD_MS,false,false,false);
    expect(r.tv.watching()).toBe(true);
    r.tick(WATCH_HOLD_MS+1,false,false,false);
    expect(r.tv.watching()).toBe(false);
    r.tick(6000,true);const off=r.jobs()[0]!;
    r.result(off.id,6001,"off");r.note("off",off.id);
    r.tick(7000,true);
    expect(r.tv.watching()).toBe(true);
    r.manual();r.tick(8000,true);
    expect(r.tv.watching()).toBe(false);
  });
  it("켤 일·끌 일이 있는 TV(켜진 TV, 우리가 끈 TV)가 있을 때만 armed다: 새 집 사진마다 판단할지 정한다",()=>{
    const r=rig();
    expect(r.tv.armed()).toBe(true);
    r.manual();
    expect(r.tv.armed()).toBe(false);
    r.note("on");
    r.tick(0,true);const off=r.jobs()[0]!;
    r.result(off.id,1,"off");r.note("off",off.id);
    expect(r.tv.armed()).toBe(true);
  });
  it("지키는 시간은 1초 간격 사진 한 장이 빠지고(2초 뒤 촬영) 그 답이 2초 늦어도 이어진다",()=>{
    expect(WATCH_HOLD_MS).toBe(4000);
  });
});

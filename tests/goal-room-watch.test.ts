import { describe,it,expect } from "vitest";
import { BusNode,MemoryBus,realClock } from "../src/bus/index.js";
import { settle } from "../src/record/replay.js";
import { managerRoutes } from "../src/manage/node.js";
import { goalRoutes } from "../src/goal/node.js";
import { RoomWatch,cupCarried,selectSearchStation,type WatchInput } from "../src/goal/room-watch.js";
import type { DirectiveResult } from "../src/contract/machines.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import type { MealEvidence } from "../src/goal/triggers.js";
import type { GoalIntent } from "../src/contract/machines.js";
import type { Station,StationMap } from "../src/contract/stations.js";
import type { TriggerFacts } from "../src/goal/triggers.js";
const station=(id:string,x:number,z:number,room="living"):Station=>({id,name:id,room,roles:["standby","observe"],position:[x,z],look_at:[x,z+1],rooms:[room],surfaces:[],observes_zone_ids:[]});
const map:StationMap={version:1,kitchen_entry:"entry",meal_watch:"meal",zones:[],surface_fronts:[],
  stations:[station("sofa",4,0),station("entry",1,5,"kitchen"),{...station("meal",0,0),roles:["observe"]}]};
const portals=[{rooms:["living","kitchen"] as [string,string],point:[1,3] as [number,number]}];
it.each(["timeout","failed","unknown","cancelled","cancelAtDeadline","window"] as const)("첫 방문 %s 뒤 남은 자리와 확인 기한을 지킨다",why=>{
  const s=setup(), checking={id:"g",since:0,until:300000};
  const facts:TriggerFacts={trail:[trail(0,0,0),trail(1,0,100)],read:()=>evidence(false,100),mealSeated:evidence(false,100),observes:()=>false,seesNobody:()=>false};
  const tick=(at:number)=>s.tick(at,{checking,facts,cupSeen:true});
  tick(200);const first=s.offers()[0]!;
  expect(first.target_id).toBe("sofa");
  if(why==="timeout") tick(first.until_ms);
  else if(why==="window") { tick(checking.until);expect(s.sent.at(-1)).toMatchObject({op:"withdraw",id:first.id}); }
  else s.w.result({id:first.id,at_ms:why==="cancelAtDeadline"?first.until_ms:500,evidence_rev:first.rev,target_id:first.target_id,outcome:why==="cancelAtDeadline"?"cancelled":why});
  tick(why==="window"?checking.until+1:31000);
  expect(s.offers().map(x=>x.target_id)).toEqual(why==="cancelled" || why==="cancelAtDeadline" || why==="window"?["sofa"]:["sofa","entry"]);
});
const trail=(x:number,z:number,at:number)=>({room:"living",position:[x,z] as [number,number],at_ms:at});
const evidence=(value:boolean, time:number)=>({value,observed_ms:time,rev:time});
function setup(){
  const sent:GoalIntent[]=[];
  const w=new RoomWatch(i=>{sent.push(i);},portals);
  const tick=(at:number,over:Partial<WatchInput>={},edge=false,meal=false)=>{
    const facts:TriggerFacts={trail:[],read:()=>evidence(edge,at),mealSeated:evidence(meal,at),observes:()=>false,seesNobody:()=>false};
    w.tick({now:at,rev:at,map,facts,checking:null,personSeen:false,cupSeen:false,cupCarried:false,...over});
  };
  return {w,tick,sent,offers:()=>sent.filter(s=>s.op==="offer")};
}
const checking={id:"goal",since:0,until:300000};
describe("집 안 관찰",()=>{
  it("냉장고 사건은 집 통로에서 goal과 manager를 거쳐 act에 방문 하나로 닿는다",async()=>{
    const bus=new MemoryBus(), epoch={boot:"boot",home:"home:1"};
    const goal=new BusNode({bus,epoch,name:"goal"}),manager=new BusNode({bus,epoch,name:"manager"}),act=new BusNode({bus,epoch,name:"act"});
    const rooms:RoomWatch=new RoomWatch(i=>out.push("/goal/intent",i),portals);
    const out=goalRoutes(goal,realClock,undefined,rooms);
    managerRoutes(manager,realClock);
    const reached:string[]=[];
    act.on("/manager/directive",async d=>{
      if(d.op!=="grant")return;
      reached.push(d.target_id);
      await act.publish("/act/directive_result",{id:d.id,target_id:d.target_id,evidence_rev:d.rev,at_ms:Date.now(),outcome:"arrived"});
    });
    const nodes=[goal,manager,act];
    try{
      for(const n of nodes)await n.prepare();
      for(const n of nodes)n.start();
      await act.publish("/act/work",{active:false,activeAction:null,docking:false,emergency:false,goal:null,handling:null,requested:false,
        at_ms:Date.now(),mode:"noonchi",tasks:[],plan:null});
      await settle(bus,nodes);
      const now=Date.now(), facts:TriggerFacts={trail:[],read:()=>evidence(true,now),mealSeated:evidence(false,now),observes:()=>false,seesNobody:()=>false};
      const input={now,rev:7,map,facts,checking:null,personSeen:false,cupSeen:false,cupCarried:false};
      rooms.tick(input);rooms.tick(input);
      await settle(bus,nodes);expect(reached).toEqual(["entry"]);
    }finally{for(const n of nodes)await n.stop();await bus.close();}
  });
  it("새 문 열림과 식사 착석에서만 한 번씩 방문한다",()=>{
    const r=setup();r.tick(0);r.tick(1,{},true);r.tick(2);
    expect(r.offers().map(x=>x.target_id)).toEqual(["entry"]);
    r.tick(4,{},false,true);r.tick(4,{},false,true);
    expect(r.offers().map(x=>x.target_id)).toEqual(["entry","meal"]);
  });
  it("냉장고 문 열림으로 주방 입구에 도착한 뒤 찍은 사진에 사람이 없으면 식탁 관찰 자리로 간다(주방 입구는 냉장고를 봐 식탁이 등 뒤다)",()=>{
    const sent:GoalIntent[]=[], w=new RoomWatch(i=>{sent.push(i);},portals);
    const tick=(at:number,door:boolean,nobodyAfter:number|null)=>w.tick({now:at,rev:at,map,checking:null,personSeen:false,cupSeen:false,cupCarried:false,
      facts:{trail:[],read:()=>evidence(door,at),mealSeated:evidence(false,at),observes:()=>false,seesNobody:(id,after)=>id==="entry" && nobodyAfter!==null && nobodyAfter>after}});
    tick(1000,true,null);
    const kitchen=sent.find(s=>s.op==="offer")!;
    expect(kitchen).toMatchObject({target_id:"entry"});
    // 도착 전에 찍은 빈 사진은 주방을 본 사진이 아니다
    tick(2000,false,1500);
    w.result({id:kitchen.id,target_id:"entry",at_ms:3000,evidence_rev:kitchen.rev,outcome:"arrived"});
    tick(3500,false,2500);
    expect(sent.filter(s=>s.op==="offer").map(s=>s.target_id)).toEqual(["entry"]);
    // 도착 뒤 사진에 아직 사람이 있으면 기다린다
    tick(4000,false,null);
    expect(sent.filter(s=>s.op==="offer").map(s=>s.target_id)).toEqual(["entry"]);
    tick(5000,false,4500);tick(5100,false,4500);
    expect(sent.filter(s=>s.op==="offer").map(s=>s.target_id)).toEqual(["entry","meal"]);
  });
  it.each(["busy","request"] as const)("주방 입구에 도착한 뒤 그만·비상(%s)으로 멈추면 뒤에 찍힌 빈 사진으로 식탁 관찰 자리로 가지 않는다",why=>{
    const sent:GoalIntent[]=[], w=new RoomWatch(i=>{sent.push(i);},portals);
    const tick=(at:number,door:boolean,nobodyAfter:number|null)=>w.tick({now:at,rev:at,map,checking:null,personSeen:false,cupSeen:false,cupCarried:false,
      facts:{trail:[],read:()=>evidence(door,at),mealSeated:evidence(false,at),observes:()=>false,seesNobody:(id,after)=>id==="entry" && nobodyAfter!==null && nobodyAfter>after}});
    tick(1000,true,null);
    const kitchen=sent.find(s=>s.op==="offer")!;
    w.result({id:kitchen.id,target_id:"entry",at_ms:3000,evidence_rev:kitchen.rev,outcome:"arrived"});
    if(why==="busy"){w.setBusy(true);tick(3500,false,null);w.setBusy(false);}
    else w.interrupt();
    tick(5000,false,4500);tick(5100,false,4500);
    expect(sent.filter(s=>s.op==="offer").map(s=>s.target_id)).toEqual(["entry"]);
  });
  it("뚜렷한 동선은 자리 선택 없이 바로 방문한다. 재등장하면 방문을 거둔다",()=>{
    const r=setup();
    const facts:TriggerFacts={trail:[trail(0,0,100),trail(1,0,300)],read:()=>evidence(false,300),mealSeated:evidence(false,300),observes:()=>false,seesNobody:()=>false};
    r.tick(3100,{checking,facts});
    expect(r.offers().map(o=>[o.kind,o.target_id])).toEqual([["visit","sofa"]]);
    r.tick(3200,{checking,personSeen:true,facts});
    expect(r.sent.at(-1)?.op).toBe("withdraw");
    r.tick(3300,{checking,personSeen:false,cupSeen:true,facts});
    expect(r.offers()).toHaveLength(2);
  });
  it("식탁에서 소파로 향하는 실제 두 발자리가 있으면 같은 방 대기 자리를 고른다",()=>{
    expect(selectSearchStation([trail(0,0,10),trail(1,0,20)],map,[],portals)).toEqual({kind:"one",id:"sofa"});
    expect(selectSearchStation([trail(1,0,10),trail(1,0,20)],map,[],portals).kind).toBe("ambiguous");
  });
  it("떠난 직후 컵 사진을 기다리고 갈림길에서 한 번만 선택을 요청한다",()=>{
    const r=setup();r.tick(0,{checking});r.tick(2999,{checking});expect(r.sent).toEqual([]);
    r.tick(3000,{checking});r.tick(3001,{checking});
    const choice=r.offers()[0]!;
    expect(choice.kind).toBe("choose_station");expect(r.offers()).toHaveLength(1);
    r.w.result({id:choice.id,evidence_rev:choice.rev,target_id:"not-in-map",at_ms:3002,outcome:"selected"});
    r.tick(3003,{checking});expect(r.offers()).toHaveLength(1);
  });
  it("취소 뒤 답·다른 근거 rev의 답은 다음 방문을 만들지 않는다",()=>{
    const r=setup();r.tick(4000,{checking,cupSeen:true});
    const c=r.offers()[0]!;
    const result={id:c.id,evidence_rev:c.rev+1,target_id:"sofa",at_ms:4001,outcome:"selected" as const};
    r.w.result(result);expect(r.offers()).toHaveLength(1);
    r.w.interrupt(); // 그만 또는 높은 우선순위의 요청
    expect(r.sent.at(-1)).toMatchObject({op:"withdraw",id:c.id});
    r.w.result({...result,evidence_rev:c.rev});r.tick(4100,{checking});
    expect(r.offers()).toHaveLength(1);
  });
  it.each([true,false])("도착 뒤 빈 자리를 확인하거나 방문 기한이 지나면 다음 자리로 간다 (사진 %s)",fresh=>{
    const r=setup();r.tick(2000,{checking,cupSeen:true});
    const c=r.offers()[0]!;
    r.w.result({id:c.id,evidence_rev:c.rev,target_id:"sofa",at_ms:2010,outcome:"selected"});
    r.tick(2011,{checking});const visit=r.offers()[1]!;
    expect(visit).toMatchObject({kind:"visit",target_id:"sofa",goal_id:"goal"});
    r.w.result({id:visit.id,evidence_rev:2020,target_id:"sofa",at_ms:2020,outcome:"arrived"});
    r.tick(2100,{checking});expect(r.offers()).toHaveLength(2);
    const facts:TriggerFacts={trail:[],read:()=>evidence(false,3000),mealSeated:evidence(false,3000),observes:(id,after)=>id==="sofa" && after===2020,seesNobody:()=>false};
    if (fresh) r.tick(3100,{checking,facts});
    else r.tick(visit.until_ms,{checking});
    expect(r.offers().map(o=>o.target_id)).toEqual(["sofa","sofa","entry"]);
  });
});

describe("컵을 들고 식탁을 떠남",()=>{
  const facts=(over:Partial<TriggerFacts>={}):TriggerFacts=>({trail:[],read:()=>evidence(false,0),mealSeated:evidence(false,0),observes:()=>false,seesNobody:()=>false,...over});
  it("컵을 든 사람이 식탁 구역을 떠나면 주방 입구로 한 번 가고, 주방 입구 사진에 사람이 없으면 식탁 관찰 자리로 돌아온다",()=>{
    const sent:GoalIntent[]=[];
    const w=new RoomWatch(i=>{sent.push(i);},portals);
    const base={checking:null,map,rev:1,personSeen:true,cupSeen:false};
    w.tick({...base,now:1000,facts:facts(),cupCarried:false});
    w.tick({...base,now:1250,facts:facts(),cupCarried:true});
    w.tick({...base,now:1500,facts:facts(),cupCarried:true});
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id)).toEqual([map.kitchen_entry]);
    w.result({id:sent[0]!.id,outcome:"arrived",target_id:map.kitchen_entry,at_ms:9000,evidence_rev:1} as DirectiveResult);
    w.tick({...base,now:12_000,facts:facts({seesNobody:()=>true}),cupCarried:false});
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id)).toEqual([map.kitchen_entry,map.meal_watch]);
  });
  it("주방 입구로 가는 동안 컵 든 사람이 사진마다 보였다 안 보였다 해도 같은 방문을 거두고 다시 내지 않는다",()=>{
    const sent:GoalIntent[]=[];
    const w=new RoomWatch(i=>{sent.push(i);},portals);
    const base={checking:null,map,rev:1,personSeen:true,cupSeen:false};
    for (const [now,carried] of [[1000,false],[1250,true],[1500,false],[1750,true],[2000,false],[2250,true]] as const)
      w.tick({...base,now,facts:facts(),cupCarried:carried});
    expect(sent.map(i=>i.op)).toEqual(["offer"]);
    expect(sent[0]).toMatchObject({op:"offer",target_id:map.kitchen_entry});
  });
  it("컵을 든 채 구역 밖: 구역 밖(outsideZones)이거나 식탁 아닌 구역이면 참, 구역을 모르거나 식탁 구역·사람 둘·컵 아닌 것이면 거짓",()=>{
    const meal=(zone:string|null,outside=false):MealEvidence=>({rev:1,count:1,zone,...(outside?{outsideZones:true}:{}),watching:false,dining:["dining_seat"],surfaces:["table_1"]});
    const person=(o:{visible?:boolean;count?:number;holding?:string[]}={})=>({visible:o.visible??true,count:o.count??1,holding:o.holding??["cup_1"]}) as WorldView["person"];
    const now=20_000;
    const held=(o:{id?:string;at?:number;seen?:number}={})=>({id:o.id??"cup_1",cls:"cup",status:"present",last_seen_ms:o.seen??o.at??now,
      facts:{place:{value:"in_hand",at_ms:o.at??now,since_ms:o.at??now,certainty:"confirmed"}}}) as unknown as WorldObject;
    const carried=(p:WorldView["person"],m:MealEvidence|undefined,objects=[held()])=>cupCarried(p,m,objects,now);
    expect(carried(person(),meal(null,true))).toBe(true);
    expect(carried(person(),meal("kitchen_entry"))).toBe(true);
    expect(carried(person(),meal(null))).toBe(false);
    expect(carried(person(),meal("dining_seat"))).toBe(false);
    expect(carried(person({count:2}),meal(null,true))).toBe(false);
    expect(carried(person({holding:["remote_1"]}),meal(null,true),[held({id:"remote_1"})])).toBe(false);
    expect(carried(person({visible:false}),meal(null,true))).toBe(false);
    expect(carried(person(),undefined)).toBe(false);
  });
  it("든 컵은 6초 안의 손에 있음만 센다: 싱크대에 둔 뒤 다시 보인 사람의 낡은 손에 있음으로 주방 입구를 다시 가지 않는다",()=>{
    const meal:MealEvidence={rev:1,count:1,zone:null,outsideZones:true,watching:false,dining:["dining_seat"],surfaces:["table_1"]};
    const person={visible:true,count:1,holding:["cup_1"]} as WorldView["person"];
    const cup=(at:number,seen=at)=>({id:"cup_1",cls:"cup",status:"present",last_seen_ms:seen,
      facts:{place:{value:"in_hand",at_ms:at,since_ms:at,certainty:"confirmed"}}}) as unknown as WorldObject;
    expect(cupCarried(person,meal,[cup(14_000)],20_000)).toBe(true);
    expect(cupCarried(person,meal,[cup(13_000)],20_000)).toBe(false);
    // 그 뒤에 본 사진에 손에 있음 답이 없었다(사실이 마지막으로 본 때보다 앞섬)
    expect(cupCarried(person,meal,[cup(19_000,19_500)],20_000)).toBe(false);
  });
});

describe("확인 중 사용자를 다시 놓침",()=>{
  const facts=(over:Partial<TriggerFacts>={}):TriggerFacts=>({trail:[],read:()=>evidence(false,0),mealSeated:evidence(false,0),observes:()=>false,seesNobody:()=>false,...over});
  // 식탁 → 주방(냉장고 쪽)으로 간 자취: 찾기 자리는 주방 입구
  const fridgeTrail=[{room:"living",position:[0,1] as [number,number],at_ms:1000},{room:"kitchen",position:[1,5] as [number,number],at_ms:2000}];
  it("확인 중 찾기 방문 뒤 본 사람을 다시 놓치면 식탁 관찰 자리로 한 번 간다",()=>{
    const sent:GoalIntent[]=[];
    const w=new RoomWatch(i=>{sent.push(i);},portals);
    const checking={id:"goal-1",since:1000,until:301_000};
    const at=(now:number,personSeen:boolean)=>w.tick({checking,map,facts:facts({trail:fridgeTrail}),rev:1,now,personSeen,cupSeen:true,cupCarried:false});
    at(5000,false);
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id)).toEqual([map.kitchen_entry]);
    w.result({id:sent.at(-1)!.id,outcome:"arrived",target_id:map.kitchen_entry!,at_ms:9000,evidence_rev:1} as DirectiveResult);
    at(10_000,true);
    at(14_000,false);
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id).at(-1)).toBe(map.meal_watch);
    at(15_000,false);
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id).filter(id=>id===map.meal_watch)).toHaveLength(1);
  });
  it("확인을 시작할 때 보이던 사람이 나가면(찾기 방문 전) 첫 방문은 자취로 고른 자리다",()=>{
    const sent:GoalIntent[]=[];
    const w=new RoomWatch(i=>{sent.push(i);},portals);
    const checking={id:"goal-1",since:1000,until:301_000};
    const at=(now:number,personSeen:boolean)=>w.tick({checking,map,facts:facts({trail:fridgeTrail}),rev:1,now,personSeen,cupSeen:true,cupCarried:false});
    at(1500,true);
    at(5000,false);
    expect(sent.filter(i=>i.op==="offer").map(i=>i.target_id)).toEqual([map.kitchen_entry]);
  });
});

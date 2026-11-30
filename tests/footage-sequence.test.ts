import {expect,it} from "vitest";
import {execFileSync} from "node:child_process";
import {detailFrames,overviewFrames,selectFrameExpression,sequenceEpisodes} from "../scripts/footage-sequence.js";
import {findCupChain} from "../scripts/footage-fsm.js";

type Verdict=Parameters<typeof sequenceEpisodes>[0];
type Group=Verdict["episodes"][number];
type Event=Group["events"][number];
const pts=Array.from({length:100},(_,i)=>i*41);
const frames=pts.map((_,i)=>i);
const spans=[{first:0,focus:48,last:95,description:"test"}];
const seen=(frame:number,cue:Event["before"]["cue"])=>({frame,cue,detail:"visible at F"+frame});
const drink:Event={action:"drink",role:"resident",clear:true,before:seen(3,"cup_near_face"),contact:seen(4,"rim_touches_mouth"),after:seen(7,"sustained_contact_or_withdrawal")};
const carry:Event={action:"carry",role:"resident",clear:true,before:seen(20,"person_holds_cup"),contact:seen(24,"cup_and_hand_translate_relative_to_scene"),after:seen(26,"same_cup_still_carried")};
const sink:Event={action:"release_sink",role:"resident",clear:true,before:seen(37,"person_still_supports_cup"),contact:seen(40,"vessel_reaches_support_in_basin"),after:seen(43,"hand_withdraws_vessel_stays_in_basin")};
const link=(fromEvent:number,toEvent:number,frames:number[]):Group["links"][number]=>({fromEvent,toEvent,frames,path:"continuous_same_pair",
  alternative:"none_plausible",personEvidence:"same uninterrupted person movement",cupEvidence:"only one vessel is carried into the basin"});
const group:Group={personKey:"person A",cupKey:"cup Q",events:[drink,carry,sink],links:[link(0,1,[7,16,20]),link(1,2,[26,30,37])]};
const check=(g:Group,shown=frames)=>sequenceEpisodes({episodes:[g],uncertainties:[]},shown,pts,spans);

it("accepts a continuously visible actor and cup with three ordered grounded actions and original source timestamps",()=>{
  const episodes=check(group);
  expect(episodes).toHaveLength(1);
  const chain=findCupChain(episodes[0].observations,"cleanup");
  expect(chain.map(f=>[f.signal,f.frame,f.ptsMs])).toEqual([["drinking",7,287],["cup_carried_by_resident",26,1066],["cup_in_sink",43,1763]]);
  expect(new Set(chain.map(f=>f.actorId)).size).toBe(1);
});
it("cannot complete a chain using a stationary held vessel, an unseen withdrawal or a gap with plausible substitution",()=>{
  const cases:Group[]=[
    {...group,events:[drink,{...carry,contact:seen(24,"person_holds_cup")},sink]},
    {...group,events:[drink,carry,{...sink,after:seen(43,"unclear")}]},
    {...group,links:[group.links[0],{...group.links[1],alternative:"competing_or_unknown"}]},
    {...group,events:[drink,carry,{...sink,role:"performer"}]},
  ];
  for(const g of cases)expect(check(g).every(e=>findCupChain(e.observations,"cleanup").length===0)).toBe(true);
  expect(check(group,frames.filter(n=>n!==43)).every(e=>findCupChain(e.observations,"cleanup").length===0)).toBe(true);
  expect(sequenceEpisodes({episodes:[group],uncertainties:[]},frames,pts,[])).toEqual([]);
});
it("keeps the same vessel across setting it down and lifting it, without treating a step back as a departure",()=>{
  const put:Event={action:"leave_cup",clear:true,role:"resident",before:seen(10,"person_still_supports_cup"),
    contact:seen(12,"cup_supported_on_table"),after:seen(15,"person_moves_away_without_cup")};
  const lift={...carry,before:seen(20,"cup_supported_on_table")};
  const same={...group,events:[drink,put,lift,sink],links:[link(0,1,[7,10]),link(1,2,[12,20]),link(2,3,[26,37])]};
  const together=check(same);
  expect(together).toHaveLength(1);
  expect(together[0].observations.map(f=>f.signal)).toEqual(["drinking","cup_on_table","cup_carried_by_resident","cup_in_sink"]);
  expect(findCupChain(together[0].observations,"cleanup")).toHaveLength(3);
  expect(check({...same,links:[same.links[0],same.links[2]]}).every(e=>!findCupChain(e.observations,"cleanup").length)).toBe(true);
  expect(check({...same,events:[drink,put,{...lift,contact:seen(24,"person_holds_cup")},sink]})
    .every(e=>!findCupChain(e.observations,"cleanup").length)).toBe(true);
});
it("accepts a linked departure and return, splitting groups when a referenced continuity frame was never supplied",()=>{
  const leave:Event={action:"leave_cup",clear:true,role:"resident",before:seen(30,"cup_supported_on_table"),contact:seen(33,"person_moves_away_without_cup"),after:seen(34,"cup_remains_after_departure")};
  const again:Event={action:"resume_drink",clear:true,role:"resident",before:seen(50,"person_returns_to_cup"),contact:seen(52,"rim_touches_mouth"),after:seen(55,"sustained_contact_or_withdrawal")};
  const same:Group={...group,events:[drink,leave,again],links:[link(0,1,[4,30]),{...link(1,2,[34,41,50]),path:"reidentified_same_pair"}]};
  expect(findCupChain(check(same)[0].observations,"reuse")).toHaveLength(3);
  const secondDrink={...drink,before:seen(50,"cup_near_face"),contact:seen(52,"rim_touches_mouth"),after:seen(55,"sustained_contact_or_withdrawal")};
  expect(findCupChain(check({...same,events:[drink,leave,secondDrink]})[0].observations,"reuse")).toHaveLength(3);
  expect(check(same,frames.filter(n=>n!==41)).every(e=>!findCupChain(e.observations,"reuse").length)).toBe(true);
});
it("accepts a witnessed pour into the same cup after its drinking resident left and returned; a tilted bottle alone is insufficient",()=>{
  const leave:Event={action:"leave_cup",clear:true,role:"resident",before:seen(30,"cup_supported_on_table"),
    contact:seen(33,"person_moves_away_without_cup"),after:seen(34,"cup_remains_after_departure")};
  const pour:Event={action:"return_and_pour",clear:true,role:"resident",before:seen(50,"person_returns_to_cup"),
    contact:seen(52,"visible_liquid_stream_enters_same_cup"),after:seen(55,"stream_stops_same_receiving_cup_remains")};
  const same:Group={...group,events:[drink,leave,pour],links:[link(0,1,[4,30]),{...link(1,2,[34,41,50]),path:"reidentified_same_pair"}]};
  const reused=(g:Group,shown=frames)=>check(g,shown).flatMap(p=>p.observations).filter(o=>o.signal==="cup_reused");
  expect(reused(same)).toMatchObject([{actor:"resident",fromFrame:50,frame:55}]);
  expect(findCupChain(check(same)[0].observations,"reuse")).toHaveLength(3);
  expect(reused({...same,events:[drink,leave,{...pour,contact:seen(52,"person_holds_cup")}]})).toEqual([]);
  expect(reused({...same,events:[drink,leave,{...pour,role:"performer"}]})).toEqual([]);
  expect(reused({...same,events:[drink,leave,{...pour,after:seen(55,"unclear")}]})).toEqual([]);
  expect(reused({...same,links:[same.links[0],{...same.links[1],alternative:"competing_or_unknown"}]})).toEqual([]);
  expect(reused({...same,events:[drink,pour],links:[link(0,1,[4,50])]})).toEqual([]);
  expect(reused(same,frames.filter(f=>f!==52))).toEqual([]);
  expect(()=>sequenceEpisodes({episodes:[same],uncertainties:[]},frames,pts,spans,1)).toThrow(/기존 판독/);
});

it("retains 0/end and includes actual source frames before, during, after a model-nominated VFR interval",()=>{
  const times=Array.from({length:1500},(_,i)=>i*34+Math.floor(i/14));
  const first=overviewFrames(times.length);expect([first[0],first.at(-1)]).toEqual([0,1499]);
  const detail=detailFrames(times,{chronology:"review",spans:[{first:700,focus:703,last:711,description:"possible interaction"}]});
  expect(detail).toEqual([...new Set(detail)].sort((a,b)=>a-b));
  expect(detail).toEqual(expect.arrayContaining([0,700,703,711,1499]));
  expect(detail.some(f=>f<700&&f>680)&&detail.some(f=>f>711&&f<731)).toBe(true);
  expect(detail.filter(f=>f>1200).length).toBeGreaterThan(20);
});

it("extracts all 230 selected source ordinals past FFmpeg's expression nesting limit",()=>{
  const ids=Array.from({length:230},(_,i)=>i*2+(i%2));
  const out=execFileSync("ffmpeg",["-hide_banner","-loglevel","error","-threads","1","-f","lavfi","-i","nullsrc=size=8x8:rate=30",
    "-vf","select='"+selectFrameExpression(ids)+"'","-frames:v",String(ids.length),"-fps_mode","passthrough","-threads:v","1","-f","framehash","-"],
    {encoding:"utf8",windowsHide:true,timeout:10000});
  const pts=out.trim().split(/\r?\n/).filter(s=>!s.startsWith("#")).map(s=>Number(s.split(",")[2]));
  expect(pts).toEqual(ids);
});

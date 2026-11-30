import { expect, it } from "vitest";
import { extendCupWindow, rememberCupWindow } from "../scripts/scene-cup-window.js";
import { mapCupMotion } from "../src/observe/recorded-cup-motion.js";
import type { CupMotionClaim } from "../src/contract/pictured-cup.js";
import { analyzeScene } from "../src/observe/scene.js";
import type { EngineFrame } from "../src/contract/observe.js";
import type { VlmClient } from "../src/infer/vlm.js";

it("carries actual earlier photos into later windows in chronological order without adding claims or duplicate images",()=>{
  const samples=[10,20,30,40,50,60,70,80].map(offsetMs=>({offsetMs,sha:"fixture-"+offsetMs}));
  const seen={drinking:false,supportedWithPerson:false,departure:false,reuse:false};
  let memory=rememberCupWindow({drinking:[],departure:[]},samples[0],{...seen,drinking:true});
  memory=rememberCupWindow(memory,samples[1],{...seen,drinking:true});
  memory=rememberCupWindow(memory,samples[2],{...seen,supportedWithPerson:true});
  memory=rememberCupWindow(memory,samples[3],{...seen,departure:true});
  expect(extendCupWindow(samples[7],[samples[5],samples[6],samples[7]],memory)).toEqual(samples.filter(s=>s.offsetMs!==50));
  expect(extendCupWindow({offsetMs:301000,sha:"last"},[],memory)).toHaveLength(1);
  const reset=rememberCupWindow(memory,samples[7],{...seen,reuse:true,drinking:true});
  expect(reset).toEqual({drinking:[samples[7]],departure:[]});
});

it("translates only chronological image times actually present in the shown and received window",()=>{
  const claim:CupMotionClaim={action:"return_and_drink",cup:"v1",drinking_ms:10,left_ms:20,before_ms:30,motion_ms:40,pour_ms:null,
    identity:"same_person_and_cup",alternatives:"none_visible",motion:"person_approaches_and_reaches_for_cup"};
  const clock=new Map([[10,1210],[20,1220],[30,1230],[40,1240]]);
  expect(mapCupMotion(claim,clock,1250)).toMatchObject({drinking_ms:1210,left_ms:1220,before_ms:1230,motion_ms:1240});
  expect(mapCupMotion({...claim,left_ms:null},clock,1250)).toBeNull();
  expect(mapCupMotion({...claim,before_ms:31},clock,1250)).toBeNull();
  expect(mapCupMotion(claim,clock,1240)).toBeNull();
});

it("keeps the actual middle sipping image cited at departure after it leaves the ordinary recent window",()=>{
  const photos=[10,20,30,40,50,60,70,80].map(offsetMs=>({offsetMs,sha:"original-"+offsetMs}));
  const ordinary={drinking:false,supportedWithPerson:false,departure:false,reuse:false};
  let memory=rememberCupWindow({drinking:[],departure:[]},photos[0],{...ordinary,drinking:true});
  memory=rememberCupWindow(memory,photos[1],{...ordinary,drinking:true});
  memory=rememberCupWindow(memory,photos[2],{...ordinary,drinking:true});
  expect(memory.drinking).toEqual([photos[0],photos[2]]);
  memory=rememberCupWindow(memory,photos[4],{...ordinary,departure:true,departureSip:photos[1]});
  const shown=extendCupWindow(photos[7],[photos[6],photos[7]],memory);
  expect(shown).toContain(photos[1]);
  expect(shown.map(p=>p.offsetMs)).toEqual([10,20,30,50,70,80]);
});

it("requests and validates image-linked motion only for the archived original window",async()=>{
  const frames:EngineFrame[]=[10,20,30,40].map(at=>({id:"e"+at,capturedAtMs:at,latestAtMs:at,jpeg:Buffer.from([at]),
    sha256:String(at),width:20,height:20,eye:null,view:null}));
  const claim:CupMotionClaim={action:"leave",cup:"v1",drinking_ms:10,left_ms:null,before_ms:20,motion_ms:30,pour_ms:null,
    identity:"same_person_and_cup",alternatives:"none_visible",motion:"person_moves_away_without_cup"};
  const base={scene:"kitchen",summary:"",objects:[{id:"v1",cls:"cup",det:null,box:{x:.2,y:.3,w:.1,h:.1}}],
    observations:[{object_id:"v1",state:"on_table"}],household:{seats:"unknown",people:[],dining_food:"unknown",cup_on_dining_table:"v1"}};
  let answer=claim;
  const requests:{schema:{schema:unknown};captions:string[]}[]=[];
  const client={json:async(q:{schema:{schema:unknown};captions:string[];parse:(t:string)=>unknown})=>{
    requests.push(q);
    const extended=JSON.stringify(q.schema.schema).includes('"cup_motion"');
    const household=extended?{...base.household,cup_motion:answer,cup_pouring:null}:base.household;
    return {value:q.parse(JSON.stringify({...base,household})),costUsd:0,model:"fixture"};
  }} as unknown as VlmClient;
  expect((await analyzeScene(client,frames,[])).scene?.household?.cup_motion).toBeUndefined();
  expect((await analyzeScene(client,frames,[],undefined,undefined,30)).scene?.household?.cup_motion).toEqual(claim);
  answer={...claim,motion_ms:31};
  expect((await analyzeScene(client,frames,[],undefined,undefined,30)).scene?.household?.cup_motion).toBeNull();
  expect(requests[1].captions.map(t=>t.match(/captured_at_ms=(\d+)/)?.[1])).toEqual(["10","20","30","40"]);
});

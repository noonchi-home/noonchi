import { expect, it } from "vitest";
import type { CupMotionClaim } from "../src/contract/pictured-cup.js";
import { PicturedCupMotion, type PicturedCupFrame } from "../src/world/state/pictured-cup-motion.js";

const cup="tracked-cup", table="registered-table";
const frame=(at:number,extra:Partial<PicturedCupFrame>={}):PicturedCupFrame=>({stream:"fixture",at,people:1,cups:1,singleCup:cup,drinking:null,
  supported:{cup,table},...extra});
const left:CupMotionClaim={action:"leave",cup,drinking_ms:10,left_ms:null,before_ms:20,motion_ms:30,pour_ms:null,
  identity:"same_person_and_cup",alternatives:"none_visible",motion:"person_moves_away_without_cup"};
const reuse:CupMotionClaim={...left,action:"return_and_drink",left_ms:40,before_ms:50,motion_ms:60,motion:"person_approaches_and_reaches_for_cup"};
function start() {
  const model=new PicturedCupMotion();
  model.observe(frame(10,{drinking:cup,supported:null}),null);
  model.observe(frame(20),null);
  model.observe(frame(30),null);
  return model;
}

it("one observed drinking person moves away from a supported cup and later returns to drink from that very cup",()=>{
  const model=start();
  expect(model.observe(frame(40,{people:0}),left)).toMatchObject({action:"cup_left",cup,at:40,table});
  model.observe(frame(50,{people:0}),null);
  model.observe(frame(60),null);
  expect(model.observe(frame(70,{drinking:cup,supported:null}),reuse)).toMatchObject({action:"cup_reused",cup,at:70,table});
  expect(model.observe(frame(80,{drinking:cup,supported:null}),reuse)).toBeNull();
});

it("a cited first picture can contribute to a departure only within the same uninterrupted confirmed table observation",()=>{
  for (const [since, currentSince, currentTable, beforeCup, expected] of [
    [20,20,table,cup,"cup_left"], [21,21,table,cup,null], [20,35,table,cup,null],
    [20,20,"other-table",cup,null], [20,20,table,null,null],
  ] as const) {
    const model=new PicturedCupMotion();
    model.observe(frame(10,{drinking:cup,supported:null}),null);
    model.observe(frame(20,{singleCup:beforeCup,supported:null}),null);
    model.observe(frame(30,{supported:{cup,table,picturedSince:since}}),null);
    const current=frame(40,{people:0,supported:{cup,table:currentTable,picturedSince:currentSince}});
    expect(model.observe(current,left)?.action ?? null).toBe(expected);
  }
});

it("absence, camera movement, another cup, another person, missing source images and stream resets supply no departure",()=>{
  for(const claim of [null,{...left,motion:"unresolved" as const},{...left,cup:"other"},{...left,identity:"uncertain" as const},
    {...left,alternatives:"competing_or_unknown" as const},{...left,before_ms:21}]) {
    expect(start().observe(frame(40,{people:0}),claim)).toBeNull();
  }
  for(const photo of [frame(40,{cups:2}),frame(40,{singleCup:"different"}),frame(40,{people:2}),frame(40,{stream:"another"}),frame(40,{supported:{cup,table:"coffee"}})]) {
    expect(start().observe(photo,left)).toBeNull();
  }
  const crowded=start();
  crowded.observe(frame(35,{people:2}),null);
  expect(crowded.observe(frame(40,{people:0}),left)).toBeNull();
});

it("requires a real intermediate liquid stream into the same table cup before counting the return as pouring",()=>{
  const claim:CupMotionClaim={...reuse,action:"return_and_pour",motion:"person_returns_with_pouring_vessel",pour_ms:65};
  for(const observed of [cup,null,"source-bottle"]) {
    const model=start();
    model.observe(frame(40,{people:0}),left);
    model.observe(frame(50,{people:0}),null);
    model.observe(frame(60),null);
    model.observe(frame(65,{pourInto:observed}),null);
    const outcome=model.observe(frame(70),claim);
    expect(outcome?.action??null).toBe(observed===cup?"cup_reused":null);
  }
});

it("a second sip requires the confirmed departure, an actual approach and the same cup, table, drinking anchor and resident",()=>{
  for(const [last,claim] of [
    [frame(70,{drinking:"other"}),reuse],[frame(70,{drinking:cup}),{...reuse,left_ms:41}],
    [frame(70,{drinking:cup}),{...reuse,motion:"unresolved"}],[frame(70,{people:0,drinking:cup}),reuse],
  ] as const) {
    const model=start(); model.observe(frame(40,{people:0}),left);
    model.observe(frame(50,{people:0}),null); model.observe(frame(60),null);
    expect(model.observe(last,claim)).toBeNull();
  }
});

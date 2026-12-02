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

// 08 e105 (2026-12-02): a returning resident's remote answered as a held cup while the left cup stayed on the table.
it("after the sip, a held extra cup is refused only in cited photos; a second person or another cup outside a hand is refused anywhere",()=>{
  const back=(between:PicturedCupFrame,claim:CupMotionClaim=reuse)=>{
    const model=start();
    model.observe(frame(40,{people:0}),left);
    model.observe(between,null);
    model.observe(frame(50,{people:0}),null);
    model.observe(frame(60),null);
    return model.observe(frame(70,{drinking:cup,supported:null}),claim)?.action ?? null;
  };
  expect(back(frame(45,{cups:2,singleCup:null,unheld:cup}))).toBe("cup_reused");
  for (const between of [frame(45,{cups:2,singleCup:null,unheld:null}),frame(45,{cups:2,singleCup:null,unheld:"other"}),
    frame(45,{cups:2,singleCup:null}),frame(45,{people:2,cups:2,singleCup:null,unheld:cup}),frame(45,{singleCup:"other"})])
    expect(back(between),JSON.stringify(between)).toBeNull();
  // A cited photo with a held extra cup is refused.
  expect(back(frame(45,{people:0,cups:2,singleCup:null,unheld:cup}),{...reuse,left_ms:45})).toBeNull();
  const leaveHeld=start();
  leaveHeld.observe(frame(35,{cups:2,singleCup:null,unheld:cup}),null);
  expect(leaveHeld.observe(frame(40,{people:0}),left)?.action).toBe("cup_left");
  const beforeHeld=new PicturedCupMotion();
  beforeHeld.observe(frame(10,{drinking:cup,supported:null}),null);
  beforeHeld.observe(frame(20,{cups:2,singleCup:null,unheld:cup}),null);
  beforeHeld.observe(frame(30),null);
  expect(beforeHeld.observe(frame(40,{people:0}),left)).toBeNull();
});

it("a return may cite a later photo that confirmed the same departure again",()=>{
  const model=start();
  expect(model.observe(frame(40,{people:0}),left)?.action).toBe("cup_left");
  // The same departure confirmed again at 45 (same cup, table and sip).
  expect(model.observe(frame(45,{people:0}),left)).toBeNull();
  model.observe(frame(50,{people:0}),null);
  model.observe(frame(60),null);
  expect(model.observe(frame(70,{drinking:cup,supported:null}),{...reuse,left_ms:45,before_ms:45}))
    .toMatchObject({action:"cup_reused",cup,at:70,left_ms:40,table});
  // A cited time that neither confirmed this departure nor shows the cup alone on that table is refused.
  const other=start();
  other.observe(frame(40,{people:0}),left);
  other.observe(frame(45,{people:0,supported:null}),null);
  other.observe(frame(50,{people:0}),null);
  other.observe(frame(60),null);
  expect(other.observe(frame(70,{drinking:cup,supported:null}),{...reuse,left_ms:45,before_ms:45})).toBeNull();
});

it("a departure confirmed again after a new uninterrupted table view still counts as the cited departure",()=>{
  const model=new PicturedCupMotion();
  model.observe(frame(10,{drinking:cup,supported:null}),null);
  model.observe(frame(20,{supported:null}),null);
  model.observe(frame(30,{supported:{cup,table,picturedSince:20}}),null);
  expect(model.observe(frame(40,{people:0,supported:{cup,table,picturedSince:20}}),left)?.action).toBe("cup_left");
  // A new table view started at 44: the repeat cannot reuse the first corroboration, but confirms the same departure.
  model.observe(frame(44,{people:0,supported:{cup,table,picturedSince:44}}),null);
  expect(model.observe(frame(45,{people:0,supported:{cup,table,picturedSince:44}}),left)).toBeNull();
  model.observe(frame(50,{people:0}),null);
  model.observe(frame(60),null);
  expect(model.observe(frame(70,{drinking:cup,supported:null}),{...reuse,left_ms:45,before_ms:45}))
    .toMatchObject({action:"cup_reused",left_ms:40});
});

it("a return may cite a photo after the departure that shows the same cup alone on that table",()=>{
  const cite=(extra:Partial<PicturedCupFrame>)=>{
    const model=start();
    expect(model.observe(frame(40,{people:0}),left)?.action).toBe("cup_left");
    model.observe(frame(45,extra),null);
    model.observe(frame(50,{people:0}),null);
    model.observe(frame(60),null);
    return model.observe(frame(70,{drinking:cup,supported:null}),{...reuse,left_ms:45,before_ms:50});
  };
  expect(cite({people:0})).toMatchObject({action:"cup_reused",left_ms:40});
  expect(cite({people:1})).toBeNull();
  expect(cite({people:0,supported:{cup,table:"other-table"}})).toBeNull();
});

it("돌아와 식탁에 남은 그 컵을 들면(그 사진에서 한 사람이 그 컵을 듦) 같은 컵 다시 씀이다. 다른 컵을 들거나 들지 않으면 아니다", () => {
  const hold: CupMotionClaim = { ...reuse, action: "return_and_hold" };
  for (const [held, expected] of [[cup, "cup_reused"], ["other", null], [null, null]] as const) {
    const model = start();
    model.observe(frame(40, { people: 0 }), left);
    model.observe(frame(50, { people: 0 }), null);
    model.observe(frame(60), null);
    expect(model.observe(frame(70, { held, supported: null }), hold)?.action ?? null, String(held)).toBe(expected);
  }
});

it("자리를 잰 컵: 식탁 옆 사진에서 자리가 아직 확정 전이어도, 뒤에 확정된 그 식탁 자리 사실이 그 사진부터 이어졌으면 떠남이다", () => {
  for (const [since, expected] of [[20, "cup_left"], [25, null]] as const) {
    const model = new PicturedCupMotion();
    model.observe(frame(10, { drinking: cup, supported: null }), null);
    model.observe(frame(20, { supported: null }), null);
    model.observe(frame(30, { supported: { cup, table, placedSince: since } }), null);
    expect(model.observe(frame(40, { people: 0, supported: { cup, table, placedSince: since } }), left)?.action ?? null, String(since)).toBe(expected);
  }
});

it("지금 사진의 식탁 이어짐이 식탁 옆 사진부터면, 그 사이 걸어 나간 사진에서 아직 확정 전이어도 떠남이다", () => {
  for (const [since, expected] of [[20, "cup_left"], [25, null]] as const) {
    for (const key of ["picturedSince", "placedSince"] as const) {
      const model = new PicturedCupMotion();
      model.observe(frame(10, { drinking: cup, supported: null }), null);
      model.observe(frame(20, { supported: null }), null);
      model.observe(frame(30, { supported: null }), null);
      expect(model.observe(frame(40, { people: 0, supported: { cup, table, [key]: since } }), left)?.action ?? null, `${key} ${since}`).toBe(expected);
    }
  }
});

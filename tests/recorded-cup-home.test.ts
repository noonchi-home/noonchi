import { expect, it } from "vitest";
import { ManualLearning } from "../src/brain/manual/store.js";
import { TOPICS } from "../src/bus/index.js";
import type { ManualEvidence } from "../src/contract/manual-learning.js";
import type { SceneObservation } from "../src/contract/observe.js";
import type { CupMotionClaim } from "../src/contract/pictured-cup.js";
import { HomeCup } from "../src/server/home/cup.js";
import type { HomeCore } from "../src/server/home/core.js";
import { WorldInputs } from "../src/world/node.js";
import { WorldState } from "../src/world/state/world.js";
import { det } from "./helpers/detectors.js";

const table={id:"dining",label:"식탁",kind:"table" as const,dining:true as const,center:[8,4] as [number,number],top:.75,radius:1};
const cup={id:"v1",cls:"cup",box:{x:.4,y:.45,w:.12,h:.14},det:null};
const leave:CupMotionClaim={cup:"v1",action:"leave",identity:"same_person_and_cup",alternatives:"none_visible",
  drinking_ms:3000,before_ms:6000,motion_ms:7000,left_ms:null,pour_ms:null,motion:"person_moves_away_without_cup"};
const reuse:CupMotionClaim={...leave,action:"return_and_pour",before_ms:9000,motion_ms:10000,left_ms:8000,
  pour_ms:11000,motion:"person_returns_with_pouring_vessel"};

it.each(["still held","no earlier grip","second cup","release before reaching","other carrier","earlier run","unverified intervening photo",
  "no current sink","other detected sink","two registered basins","unmapped second basin","no registered target","not currently held"] as const)(
  "exposes the single pictured basin without a measured pose only during a continuous source carry: %s",mode=>{
    const basin={...table,id:"kitchen-basin",dining:undefined,kind:"sink" as const,basin:{
      center:[8,4] as [number,number],size:[.8,.6] as [number,number],facing_deg:0}};
    const surfaces=mode==="two registered basins" ? [basin,{...basin,id:"other"}] :
      mode==="unmapped second basin" ? [basin,{...basin,id:"other",basin:undefined}] : mode==="no registered target" ? [] : [basin];
    const world=new WorldState({evidenceStepMs:1000,surfaces:()=>surfaces,devices:()=>[],roomAt:()=>null,floorAt:()=>0});
    let now=0;
    const input=new WorldInputs(world,()=>now);
    for(let i=1;i<=7;i++) {
      now=1000*i;
      const end=i===7, interrupted=i===6;
      const carried=i===5 && mode!=="no earlier grip";
      const released=interrupted && mode==="release before reaching" || end && mode==="not currently held";
      const frame={id:"f"+i,capturedAtMs:now,latestAtMs:now,eye:null,view:null,width:480,height:360,
        ...(interrupted && mode==="unverified intervening photo" ? {} : {verified_source_image:end && mode==="earlier run" ? "second" : "original"})};
      const sinks=end && mode!=="no current sink" ? [det("sink",.98,[100,120,250,180])] : [];
      input.frame(frame,sinks);
      const h:NonNullable<SceneObservation["household"]>={people:[],seats:"unknown",dining_food:"unknown",
        cup_handling:carried?{by:"camera_holder",cup:cup.id,action:"carry"}:interrupted && mode==="other carrier"?{by:"d4",cup:cup.id,action:"carry"}:null,
        held_cup_over_basin:end?{cup:cup.id,sink:mode==="other detected sink"?"d8":"d1",carry_ms:5000,
          identity:"same_camera_holder_and_cup",contact:"gripped_at_open_kitchen_basin_rim"}:null};
      const scene:SceneObservation={household:h,objects:[cup,...(interrupted && mode==="second cup"?[{...cup,id:"v2",box:{...cup.box,x:.7}}]:[])],
        observations:[{object_id:cup.id,state:released?"in_sink":"in_hand"}]};
      input.scene({kind:"scene",frame_id:frame.id,observed_ms:now,scene});
    }
    const w=world.view(now);
    expect(w.eye).toBeNull();
    expect(w.household_photo?.proof).toBeNull();
    expect(w.household_photo?.held_cup_over_basin).toEqual(mode==="still held"?{cup:"cup_1",surface:basin.id,carry_ms:5000}:undefined);
  });

it.each(["pour","sip","duplicate box","bottle held","empty frame only","different resident","other cup","held extra cup","other phone run","unverified frame",
  "first table image","interrupted table images","missing table image","late missing table image","late unknown table"] as const)(
  "original without a camera pose traverses World, HomeCup and the resident journal: %s", mode=>{
    const learning=new ManualLearning(":memory:","case","home");
    let now=0;
    const sent:string[]=[];
    const core={
      manual:learning,nowMs:()=>now,epoch:{boot:"test",home:"home"},twin:{home:{id:"home"}},
      scene:{stations:{meal_watch:{}}},goalFacts:{meal:{zone:null,count:null,surfaces:[table.id],dining:["dining-area"]}},
      out:{act:{push:(_topic:string,event:{kind:string})=>sent.push(event.kind)}},
      phone:{cameraInput:(_ref:string,at:number)=>({evidence:{medium:"video",ref:"fixture-clip",offsetMs:at}}),
        videoRun:(e?:ManualEvidence)=>mode==="other phone run" && now>=8000 && e?.offsetMs===3000 ? "other" : "run",
        acceptsManualActions:()=>false},
    };
    const home=new HomeCup(core as unknown as HomeCore);
    const world=new WorldState({evidenceStepMs:1000,surfaces:()=>[table],devices:()=>[],roomAt:()=>null,floorAt:()=>0});
    const input=new WorldInputs(world,()=>now);
    try {
      for(let step=1;step<=12;step++){
        now=step*1000;
        const id="e"+step;
        const person=step!==8 && step!==9;
        const sip=step<=3 || (step===12 && (mode==="sip" || mode==="held extra cup"));
        const other=mode==="other cup" && step===10;
        // The scene model listed the same cup twice with almost the same box (07 original 58.4 s and 68.4 s).
        const twice=mode==="duplicate box" && step===10;
        // 08 original 44.4 s (e105): the returning resident's remote answered as a held box-less cup while the left cup stayed on the table.
        // The return cites the next one-cup photo as its approach.
        const extra=mode==="held extra cup" && step===10;
        const source=mode!=="unverified frame" || step!==7;
        const earlyTable = ["first table image","interrupted table images","missing table image","late missing table image","late unknown table"].includes(mode);
        const action=step===8 && mode!=="empty frame only" ? {...leave,before_ms:earlyTable ? 4000 : leave.before_ms} : step===12 && !earlyTable
          ? mode==="sip" ? {...reuse,action:"return_and_drink" as const,pour_ms:null,motion:"person_approaches_and_reaches_for_cup" as const}
            : mode==="held extra cup" ? {...reuse,action:"return_and_drink" as const,pour_ms:null,motion_ms:11000,motion:"person_approaches_and_reaches_for_cup" as const}
            : {...reuse,identity:mode==="different resident" ? "uncertain" as const : reuse.identity} : null;
        const h:NonNullable<SceneObservation["household"]>={
          people:person?[{id:"d1",attention:"unknown"}]:[],seats:"unknown",dining_food:"unknown",
          cup_drinking:sip ? {cup:cup.id,by:"d1"} : null,cup_on_dining_table:sip || (mode==="interrupted table images" && step===5) ? null : cup.id,
          cup_pouring:step===11 && mode!=="bottle held" && mode!=="held extra cup" ? {cup:cup.id,by:"d1"} : null,cup_motion:action,
        };
        const frame={id,capturedAtMs:now,latestAtMs:now,eye:null,view:null,width:480,height:360,
          ...(source ? {verified_source_image:"fixture-run-1"} : {})};
        input.frame(frame,person?[det("person",.98,[50,30,80,240])]:[]);
        const scene:SceneObservation={household:h,objects:[cup,...(other?[{...cup,id:"v2",box:{...cup.box,x:.7}}]:[]),...(twice?[{...cup,id:"v2",box:{...cup.box,x:cup.box.x+.01}}]:[]),
          ...(extra?[{id:"cup_1",cls:"cup",box:{x:.1,y:.08,w:.17,h:.67},det:null}]:[])],
          observations:[{object_id:cup.id,state:sip?"in_hand":"on_table"},...(extra?[{object_id:"cup_1",state:"in_hand" as const}]:[])]};
        const body=TOPICS["/perception/scene"].body.parse({kind:"scene",frame_id:id,observed_ms:now,scene});
        if (mode==="missing table image" && step===5) input.scene({kind:"missing",frame_id:id,observed_ms:now,missing:"timeout"});
        else input.scene(body);
        if (mode==="late missing table image" && step===7)
          input.scene({kind:"missing",frame_id:"missing",observed_ms:5500,missing:"timeout"});
        if (mode==="late unknown table" && step===7)
          input.scene({kind:"scene",frame_id:"late",observed_ms:5500,scene:{...scene,household:{...h,cup_on_dining_table:null}}});
        const view=world.view(now);
        expect(view.household_photo?.proof).toBeNull();
        expect(view.person.position).toBeNull();
        expect(view.objects.every(o=>o.position===null)).toBe(true);
        expect(TOPICS["/world/household_photo"].body.safeParse({photo:view.household_photo}).success).toBe(true);
        home.see(view); home.see(view);
      }
      const events=learning.snapshot().entries.flatMap(e=>e.observation?[e.observation]:[]);
      const rows=events.filter(e=>["cup_left","cup_reused"].includes(e.signal)).map(e=>[e.signal,e.target,e.actor,e.evidence.offsetMs]);
      const departed=!["empty frame only","unverified frame","other phone run","interrupted table images","missing table image","late missing table image","late unknown table"].includes(mode);
      const completed=mode==="pour" || mode==="sip" || mode==="duplicate box" || mode==="held extra cup";
      expect(rows).toEqual([...(departed?[["cup_left","cup_1","resident",8000]]:[]),
        ...(completed?[["cup_reused","cup_1","resident",12000]]:[])]);
      expect(sent.includes("reused")).toBe(completed);
      expect(sent.includes("cup_left")).toBe(departed);
      expect(events.filter(e=>e.signal==="drinking" && e.evidence.offsetMs===12000)).toHaveLength(0);
    } finally { learning.close(); }
  });

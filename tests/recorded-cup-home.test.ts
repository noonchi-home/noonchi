import { expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import { WorldInputs } from "../src/world/node.js";
import { WorldState } from "../src/world/state/world.js";
import { det } from "./helpers/detectors.js";

const table={id:"dining",label:"식탁",kind:"table" as const,dining:true as const,center:[8,4] as [number,number],top:.75,radius:1};
const cup={id:"v1",cls:"cup",box:{x:.4,y:.45,w:.12,h:.14},det:null};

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

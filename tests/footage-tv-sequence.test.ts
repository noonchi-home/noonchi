import {expect,it} from "vitest";
import {tvSequenceFacts,type TvVisualRead} from "../scripts/footage-tv-sequence.js";
const box=(left:number,top:number,right:number,bottom:number)=>({left,top,right,bottom});
const person=box(410,210,500,560),empty=box(600,320,740,780),panel=box(30,210,290,510);
const m=(frame:number,b=panel)=>({frame,box:b,detail:"observed in source frame "+frame});
const station:TvVisualRead["stations"][number]={panelKey:"set-by-cabinet",viewerKey:"viewer-with-stripes",viewerRole:"resident",panelContinuity:"same_identifiable_set",
  powered:[{...m(2),state:"visible_active_program"}],
  watching:{...m(10,person),attention:"seated_watching_identified_tv",panelLink:"oriented toward lit panel across room"},
  departure:{first:12,middle:14,last:17,motion:"same_sitter_visibly_leaves_position",seated:"sitting",moving:"rises",left:"walks away from the position"},
  vacancy:{occupiedFrame:10,laterFrame:26,occupiedPerson:person,formerBodyAtLaterView:empty,support:"same_physical_sitting_position",furnishingExtent:"partial",
    visibility:"former_head_and_torso_unobstructed",occupant:"clearly_absent",otherViewer:"none_in_viewing_position",intervening:"no_competing_viewer_or_power_cycle_observed",
    visibleBackground:"clear through former head and torso",geometry:"landmarks retain their relative position",
    fixedLandmarks:[{feature:"window trim",occupiedBox:box(80,10,110,550),laterBox:box(280,120,330,800),relationToFormerBody:"left"},
      {feature:"seat edge",occupiedBox:box(450,590,720,690),laterBox:box(630,810,900,910),relationToFormerBody:"below"}]},
  off:{lastLit:m(30),firstDark:m(31),stillDark:m(33),change:"same_panel_loses_power",distinguishingEvidence:"program gives way to sustained unlit same panel"}};
const read=(s:typeof station):TvVisualRead=>({stations:[s],uncertainties:[]});
const pts=Array.from({length:40},(_,i)=>i*95+i%2);
it("recognizes an unobstructed former sitting volume from another camera angle even when only part of the sofa remains in view",()=>{
  const other={...station,panelKey:"other-reader-panel",viewerKey:"local-person",vacancy:{...station.vacancy!,formerBodyAtLaterView:box(615,333,748,775)}};
  const result=tvSequenceFacts(read(station),read(other),pts);
  expect(result.facts.map(f=>[f.signal,f.frame,f.ptsMs])).toEqual([["tv_on",2,pts[2]],["watching",10,pts[10]],["viewer_left",17,pts[17]],
    ["viewing_area_empty",26,pts[26]],["tv_off",31,pts[31]]]);
  expect(result.timingConfirmed).toBe(true);
  expect(result.facts[1].actorId).toBe(result.facts[2].actorId);
});
it.each(["former_body_outside_frame","partly_occluded","unknown"] as const)("blocks command evidence when one read reports %s",visibility=>{
  const other={...station,vacancy:{...station.vacancy!,visibility}};
  expect(tvSequenceFacts(read(station),read(other),pts).facts).toEqual([]);
});
it("requires a single traceable departure and two fixed landmarks, rejects a different apparent seat or returning viewer",()=>{
  const rechecks:typeof station[]=[{...station,departure:null},{...station,departure:{...station.departure!,motion:"camera_movement_only"}},
    {...station,vacancy:{...station.vacancy!,fixedLandmarks:station.vacancy!.fixedLandmarks.slice(0,1)}},
    {...station,vacancy:{...station.vacancy!,formerBodyAtLaterView:box(0,0,140,180)}},
    {...station,vacancy:{...station.vacancy!,intervening:"competing_event"}}];
  for(const s of rechecks)expect(tvSequenceFacts(read(station),read(s),pts).facts).toEqual([]);
});
it("keeps the true vacancy time when later power is unknown, and records an earlier physical shutdown before the vacancy",()=>{
  const noOff=tvSequenceFacts(read(station),read({...station,off:null}),pts);
  expect(noOff.facts.find(f=>f.signal==="viewing_area_empty")?.frame).toBe(26);expect(noOff.timingConfirmed).toBe(false);
  const early={...station,off:{...station.off!,lastLit:m(21),firstDark:m(22),stillDark:m(24)}};
  const r=tvSequenceFacts(read(early),read(early),pts);
  expect(r.facts.map(f=>f.signal).slice(-2)).toEqual(["tv_off","viewing_area_empty"]);
  expect(r.timingConfirmed).toBe(false);
});

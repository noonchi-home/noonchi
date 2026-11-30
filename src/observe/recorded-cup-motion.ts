import type { CupMotionClaim } from "../contract/pictured-cup.js";
import type { EngineFrame, SceneObservation } from "../contract/observe.js";
import { INSIDE_VISIBLE, STATES } from "../world/vocab.js";
import type { SceneDetection } from "./scene.js";

export function recordedCupRelations(scene:SceneObservation, frames:readonly EngineFrame[], people:ReadonlySet<string>, sinks:readonly SceneDetection[]=[]):SceneObservation {
  const h=scene.household;
  if(!h) return scene;
  const cups=(scene.objects ?? []).filter(o=>o.cls==="cup");
  const pictured=(id:string | null | undefined)=>id ? cups.find(o=>o.id===id || o.det===id) : undefined;
  const p=h.cup_pouring;
  const pour=p && h.people.length===1 && h.people[0]?.id===p.by && people.has(p.by) && pictured(p.cup);
  let claim=h.cup_motion ?? null;
  if(claim) {
    const cup=pictured(claim.cup);
    const current=claim.action==="return_and_drink" ? pictured(h.cup_drinking?.cup) : pictured(h.cup_on_dining_table);
    const times=new Map(frames.map(f=>[f.capturedAtMs,f.capturedAtMs]));
    claim=cup && cup===current ? mapCupMotion({...claim,cup:cup.id},times,frames.at(-1)!.capturedAtMs) : null;
  }
  const reach=h.held_cup_over_basin;
  const held=reach && pictured(reach.cup), sink=sinks.length===1 ? sinks[0] : null;
  const current=frames.at(-1);
  let sinkReach=null;
  const inKitchen=["kitchen","주방","부엌"].includes(scene.scene.trim().toLowerCase());
  if (reach?.identity==="same_camera_holder_and_cup" && reach.contact==="gripped_at_open_kitchen_basin_rim" &&
    inKitchen && held && cups.length===1 && h.people.length<=1 && sink?.id===reach.sink && current) {
    const states=scene.observations.filter(o=>o.object_id===held.id || o.object_id===held.det).map(o=>o.state);
    const [x,y,w,height]=sink.box;
    const bottom=(held.box.y+held.box.h)*current.height;
    const atRim=held.box.x*current.width<x+w && (held.box.x+held.box.w)*current.width>x && bottom>=y && bottom<=y+height;
    const handling=h.cup_handling;
    if (atRim && states.includes("in_hand") && !states.some(s=>s==="not_visible" || s!==INSIDE_VISIBLE && s!=="in_hand" && STATES[s].facet==="place") &&
      (!handling || handling.action==="carry" && handling.by==="camera_holder" && pictured(handling.cup)===held) &&
      !scene.observations.some(o=>o.object_id===sink.id && o.state==="not_visible") &&
      frames.slice(0,-1).some(f=>f.capturedAtMs===reach.carry_ms && f.capturedAtMs<current.capturedAtMs))
      sinkReach={...reach,cup:held.id};
  }
  return {...scene,household:{...h,cup_pouring:pour ? {cup:pour.id,by:p!.by} : null,cup_motion:claim,
    held_cup_over_basin:sinkReach}};
}

export function onRecordingClock(scene:SceneObservation,captures:ReadonlyMap<number,number>,now:number):SceneObservation {
  const h=scene.household;
  if (!h?.cup_motion && !h?.held_cup_over_basin) return scene;
  const reach=h.held_cup_over_basin, carry=reach && captures.get(reach.carry_ms);
  return {...scene,household:{...h,
    ...(h.cup_motion ? {cup_motion:mapCupMotion(h.cup_motion,captures,now)} : {}),
    ...(reach ? {held_cup_over_basin:carry!=null && carry<now ? {...reach,carry_ms:carry} : null} : {})}};
}

/** Maps verified source offsets to the actual timestamps of the same images on the phone connection. */
export function mapCupMotion(claim:CupMotionClaim, captures:ReadonlyMap<number,number>, current:number):CupMotionClaim | null {
  if (claim.identity!=="same_person_and_cup" || claim.alternatives!=="none_visible") return null;
  const expected={leave:"person_moves_away_without_cup",return_and_drink:"person_approaches_and_reaches_for_cup",return_and_pour:"person_returns_with_pouring_vessel"} as const;
  if (claim.motion!==expected[claim.action]) return null;
  const sip=captures.get(claim.drinking_ms), before=captures.get(claim.before_ms), moving=captures.get(claim.motion_ms);
  const left=claim.left_ms===null ? null : captures.get(claim.left_ms);
  const pour=claim.pour_ms==null ? null : captures.get(claim.pour_ms);
  if(sip===undefined || before===undefined || moving===undefined || left===undefined ||
    !(sip < before && before < moving && moving < current)) return null;
  if(claim.action==="leave" ? left!==null : left===null || !(sip < left && left <= before)) return null;
  if(claim.action==="return_and_pour" ? pour==null || !(moving<pour && pour<current) : pour!==null) return null;
  return {...claim,drinking_ms:sip,before_ms:before,motion_ms:moving,left_ms:left,pour_ms:pour ?? null};
}

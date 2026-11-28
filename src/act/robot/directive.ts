import type { DirectiveResult, HouseholdOffer, ManagerDirective } from "../../contract/machines.js";

import type { TrackCore } from "../track/core.js";
import { StationReach, stationSeen } from "./station-arrival.js";
import { eyeNow, idleLine, phoneBlocked, sendLine, type IdleSlot } from "./phone-line.js";
import { josa } from "../../shared/korean.js";

export function visitPhoneBusy(core:TrackCore) {
  return phoneBlocked(core,core.clock.now(),!!core.open()?.asking) || !!(core.finding || core.idlePeek || core.dock.busy() || core.notice);
}
const ARRIVAL_M=0.5;
export function stationDirectives(core:TrackCore) {
  let slot:IdleSlot|null=null;
  const port=core.o.stations;
  const reach=new StationReach();
  return new DirectiveRunner({
    now:()=>core.clock.now(), rev:()=>port?.rev() ?? 0,
    personSeen:()=>core.o.state.view().person.visible,
    blocked:job=>{
      const ctx=core.start.context();
      return core.stopped || ctx.emergency || !!ctx.requested ||
        (job.kind==="choose_station" && (!!ctx.activeAction || ctx.docking || !!core.o.phone.talking?.())) ||
        (job.kind==="visit" && (!!ctx.activeAction || visitPhoneBusy(core)));
    },
    visit:job=>{
      const station=port?.target(job.target_id);
      if (!station) return false;
      // 배운 습관으로 확인하러 가는 방문은 그 까닭을 생각 말풍선에 올린다
      if (job.kind==="visit" && job.note) core.o.events.thought?.(job.note,job.id);
      core.dock.drop();
      slot={id:job.id,sent:null,spokeAt:0,visionAt:0};
      const nav=core.walk(job.id,{id:station.id,label:station.label,position:station.position},true);
      // 관찰 자리는 그 자리가 보는 구역을 비춰야 사진이 그 구역을 담는다(폰 방향 안내)
      const text=josa(station.label,"으로/로")+" 이동해 "+(station.look?.label ? josa(station.look.label,"을/를")+" 비춰 주세요." : "주세요.");
      sendLine(idleLine(core,slot),{type:"command",id:job.id,step:job.id+":go",kind:"go",near_m:ARRIVAL_M,
        text,choices:[],speak:true,vision:nav?.vision??null,
        target:{id:station.id,label:station.label,position:station.position,...(station.look?{look:station.look.position}:{})},...(nav?{guide:nav.guide}:{})},core.clock.now());
      return true;
    },
    shown:id=>slot?.id===id && core.robot.commands.shows(id) ? slot.sent : null,
    clear:id=>{ if (slot?.id===id) { idleLine(core,slot).clear();slot=null; } },
    arrived:job=>{
      const eye=eyeNow(core,core.clock.now()), target=port?.target(job.target_id);
      const nav=core.walk(job.id,target?{id:target.id,label:target.label,position:target.position}:null,true);
      if(nav){
        if(slot?.id===job.id && slot.sent && (slot.sent.guide?.revision!==nav.guide?.revision || slot.sent.vision!==nav.vision))
          idleLine(core,slot).show({...slot.sent,speak:false,guide:nav.guide,vision:nav.vision});
      }
      const near=nav ? nav.arrived : !!(eye && target && Math.hypot(eye.position[0]-target.position[0],eye.position[1]-target.position[2])<=ARRIVAL_M);
      // 비출 곳이 있는 자리는 닿은 뒤 그쪽을 찍은 사진이 있어야 도착이다: 반경 안에서 반대쪽을 보면 그 자리 사진이 구역을 담지 못한다
      const now=core.clock.now(), since=reach.since(job.id,!!(near && target),now);
      const rule=since!==null && target ? stationSeen(core,target,ARRIVAL_M,now,since) : null;
      if(rule) { reach.forget(job.id); core.o.events.log?.(`관찰 자리 도착 ${job.target_id}: ${rule}`); }
      return rule!==null;
    },
    tv:async(job,stillActive)=>{
      const live=()=>stillActive() && port?.tvAllowed?.(job)===true;
      const runner=core.o.appliances.run;
      if (!runner || !live()) return false;
      const power=job.kind==="tv_on" ? "on" : "off";
      const result=await runner.run(power==="on" ? "turn_on" : "turn_off",job.target_id,{},live,job.id,power==="off" ? "tv_rule" : undefined);
      if (result.unverified) return "unknown";
      if (result.data === "already_set") return "already_set";
      return result.ok && typeof result.state==="object" && result.state?.power===power;
    },
    choose:(job,signal)=>port?.choose?.(job,signal) ?? Promise.resolve(null),
    result:r=>port?.result(r),
  });
}
interface DirectivePort {
  now():number;
  rev():number;
  blocked(job:HouseholdOffer):boolean;
  personSeen?():boolean;
  visit(job:HouseholdOffer):boolean;
  arrived(job:HouseholdOffer):boolean;
  shown?(id:string):import("../../contract/phone.js").PlannedCommand|null;
  clear(id:string):void;
  choose?(job:Extract<HouseholdOffer,{kind:"choose_station"}>,signal:AbortSignal):Promise<string|null>;
  tv?(job:HouseholdOffer,live:()=>boolean):Promise<boolean | "unknown" | "already_set">;
  result(result:DirectiveResult):void;
}

/** One runner per home epoch. Only the actor owns the phone command and the terminal result. */
export class DirectiveRunner {
  private readonly active=new Map<string,HouseholdOffer>();
  private readonly finished=new Set<string>();
  private selections=new Map<string,AbortController>();
  private displayed:string|null=null;
  private closed=false;
  constructor(private readonly port:DirectivePort) {}

  shown() { return this.displayed ? this.port.shown?.(this.displayed) ?? null : null; }

  receive(message:ManagerDirective) {
    if (this.closed) return;
    if (message.op==="revoke") {
      const job = this.active.get(message.id);
      if (job) this.finish(job,this.interruption(job) ?? "cancelled");
      this.finished.add(message.id); // A grant may still be waiting for its world revision.
      return;
    }
    if (this.active.has(message.id) || this.finished.has(message.id)) return;
    this.active.set(message.id,message);
    const stop = this.interruption(message);
    if (stop) this.finish(message,stop);
    else if (message.kind==="visit") {
      if (this.port.arrived(message)) this.finish(message,"arrived");
      else if (!this.port.visit(message)) this.finish(message,"unknown");
      else this.displayed=message.id;
    } else if (message.kind==="choose_station" && this.port.choose) {
      const abort=new AbortController();
      this.selections.set(message.id,abort);
      void this.port.choose(message,abort.signal).then(id=>{
        if (abort.signal.aborted) return;
        const stop = this.interruption(message);
        if (stop) this.finish(message,stop);
        else if (id && message.candidates.includes(id)) this.finish(message,"selected",id);
        else this.finish(message,"unknown");
      },()=>this.finish(message,"unknown"));
    } else if ((message.kind==="tv_on" || message.kind==="tv_off") && this.port.tv) {
      const live=()=>this.active.has(message.id) && !this.interruption(message);
      void this.port.tv(message,live).then(ok=>{
        if (ok === "unknown" || ok === "already_set") return this.finish(message,ok);
        if (!ok || !live()) return this.finish(message,"failed");
        if (!this.active.delete(message.id)) return;
        this.finished.add(message.id);
        this.port.result({id:message.id,target_id:message.target_id,at_ms:this.port.now(),evidence_rev:this.port.rev(),
          outcome:"applied",command_id:message.id,expected_power:message.kind==="tv_on" ? "on" : "off"});
      },()=>this.finish(message,"failed"));
    } else this.finish(message,"unknown");
  }

  private interruption(job:HouseholdOffer) {
    if (this.port.blocked(job)) return "cancelled";
    if (this.port.now() >= job.until_ms || (job.goal_id && this.port.personSeen?.())) return "unknown";
    return null;
  }
  tick() {
    for (const job of this.active.values()) {
      const stop = this.interruption(job);
      if (stop) this.finish(job,stop);
      else if (job.kind==="visit" && this.port.arrived(job)) this.finish(job,"arrived");
    }
  }
  cancel(id?:string) {
    let cancelled=false;
    for (const job of this.active.values()) if (!id || job.id===id) {
      this.finish(job,"cancelled");
      cancelled=true;
    }
    return cancelled;
  }
  close() { this.cancel(); this.closed=true; this.finished.clear(); }
  private finish(job:HouseholdOffer,outcome:Exclude<DirectiveResult["outcome"],"applied">,target=job.target_id) {
    if (!this.active.delete(job.id)) return;
    this.finished.add(job.id);
    this.selections.get(job.id)?.abort();this.selections.delete(job.id);
    if (this.displayed===job.id) { this.displayed=null; this.port.clear(job.id); }
    this.port.result({id:job.id,target_id:target,at_ms:this.port.now(),evidence_rev:job.kind==="choose_station"?job.rev:this.port.rev(),outcome});
  }
}

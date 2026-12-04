// 계획 뒤 잠시 본 다음 사용자 방의 대기 자리(바로 정리로 컵을 치운 뒤 5분은 식탁 관찰 자리), 실제 저전력이면 충전 자리로 간다.
import type { PlannedCommand } from "../../contract/phone.js";
import type { WorldView } from "../../contract/world.js";
import type { StationMap } from "../../contract/stations.js";
import { standbyFor } from "../../layout/index.js";
import { userRoomOf } from "../../world/index.js";
import { josa } from "../../shared/korean.js";
import { StationReach, stationSeen } from "./station-arrival.js";
import { dockId } from "../dock-step.js";
import { DOCK_TEXT, VISION_TEXT } from "../labels.js";
import { cupRuleOf } from "../../brain/index.js";
import { STEP_DONE } from "../prompts.js";
import { Part, type Run } from "../track/core.js";
import { eyeNow, idleLine, refreshLine, sendLine, type IdleSlot } from "./phone-line.js";

export const DOCK = { nearM: 1.2, lookMs: 3000, totalMs: 120_000 } as const;
/** 바로 정리로 컵을 치운 뒤 식탁 관찰 자리로 돌아가는 동안(ms, 컵 사건 창과 같다). */
const MEAL_LOOK_MS = 300_000;
const MEAL_LOOK_ACTION = "컵 치우기";
const STATION_NEAR_M = 0.5;
export { USER_ROOM_MS } from "../../world/index.js";
type Position = [number, number, number];
type Destination = {kind: "station"; id: string} | {kind: "dock"; position: Position};
type Place = {id: string; label: string; position: Position; look: {label: string | null; position: Position} | null};
/** 녹화 모드 도착: 폰 격자 점이 그 자리(대기 자리 격자 점)와 같은가. */
const onPoint = (eye: [number, number], place: Place) => Math.hypot(eye[0]-place.position[0], eye[1]-place.position[2]) < 1e-6;

/** 계획 뒤 돌아갈 자리: 실제 저전력이면 충전 자리, 아니면 사용자 방 대기 자리(밤 규칙은 뺐다: 밤에도 사용자 곁을 본다, 11-28 B3). */
export function returnTarget(ctx: {batteryLow: boolean | null; userRoom: string | null; mealLook: string | null}, map: StationMap | null, dock: Position | null): Destination | null {
  if (ctx.batteryLow === true) return dock ? {kind:"dock", position:dock} : null;
  // 바로 정리로 치운 뒤: 사용자가 돌아와 컵을 찾는지 식탁을 본다(컵 ③)
  if (ctx.mealLook && map?.stations.some((s) => s.id === ctx.mealLook)) return {kind:"station", id:ctx.mealLook};
  const station = ctx.userRoom && map ? standbyFor(map, ctx.userRoom) : null;
  return station ? {kind:"station", id:station.id} : null;
}

export interface DockSlot extends IdleSlot {
  phase: "look" | "go";
  target: Place | null;
  charging: boolean;
  startedAt: number;
  decision: string;
}

/** 아는 사실로 본 사용자 위치 한 줄. */
export function userWhere(world: Pick<WorldView, "person">): string {
  const p = world.person;
  if (p.visible && p.room_label) return DOCK_TEXT.userHere(p.room_label);
  if (p.room_label) return DOCK_TEXT.userLast(p.room_label);
  return DOCK_TEXT.userUnknown;
}

export class Dock extends Part {
  private seq = 0;
  private standby: Place | null = null;
  /** 돌아갈 자리에 닿은 때(그 뒤 찍은 사진으로 도착을 본다). */
  private readonly reach = new StationReach();
  /** 바로 정리로 컵을 치운 계획이 끝난 뒤 식탁 관찰 자리로 돌아가는 기한(시계 ms). */
  private mealLookUntil = 0;
  /** 끝난 뒤 돌아갈 자리로 가는 길에 오른(go) 계획의 판단 id. */
  private departed: string | null = null;

  /** 그 판단의 계획이 끝난 뒤 로봇이 돌아갈 자리로 가는 길에 올랐는가(그 자리를 떴다). */
  leftAfter(decision: string): boolean {
    return this.departed === decision;
  }

  private context(now: number) {
    // 사용자 방은 한 사람만 보인 사진으로 쌓인 자취의 마지막 방(src/world/user-room.ts)
    const userRoom = userRoomOf(this.o.state.view(), now)?.room ?? null;
    const mealLook = now < this.mealLookUntil ? this.o.stations?.map?.()?.meal_watch ?? null : null;
    return {userRoom, mealLook, batteryLow:this.o.layout.batteryLow?.() ?? null};
  }

  /** 지금 기억의 컵 습관이 「일어나면 바로 정리」인가(마시는 중 → 컵 치우기 고정 글 화살표). */
  private leaveClear(): boolean {
    const h = this.o.brain.habit?.();
    return !!h && "states" in h.memory && h.memory.states.some((s) => s.next.some((e) => cupRuleOf(s.id, { to: e.to, on: e.on, action: e.action ?? null }) === "cup_leave_clear"));
  }

  /** 취소해도 돌아갈 판단(사용자 FSM 컵 치우기 중 다시 앉음, 사용자 결정 12-03: 남은 단계를 취소하고 대기 자리로). */
  private readonly backAfterCancel = new Set<string>();
  returnOnCancel(decision: string): void { this.backAfterCancel.add(decision); }

  planClosed(r: Run, close: "done" | "failed" | "cancelled" | null): void {
    const back = this.backAfterCancel.delete(r.decision.id);
    if (this.core.stopped || close === null || (close === "cancelled" && !back) || r.at < 0) return;
    const now = this.clock.now();
    if (close === "done" && r.decision.action === MEAL_LOOK_ACTION && this.leaveClear()) this.mealLookUntil = now + MEAL_LOOK_MS;
    const ctx = this.context(now);
    if (ctx.batteryLow === true ? !this.o.layout.dock?.() : !this.o.stations?.map?.()?.stations.some(s => s.roles.includes("standby") || s.id === ctx.mealLook)) return;
    this.drop();
    this.core.docking = {id:dockId(++this.seq), sent:null, spokeAt:now, visionAt:now, phase:"look", target:null,
      charging:ctx.batteryLow === true, startedAt:now, decision:r.decision.id};
  }

  state(): "look" | "go" | "room" | "standby" | null {
    const q = this.core.docking;
    if (q) return q.phase === "go" && !q.charging ? "room" : q.phase;
    return this.standby ? "standby" : null;
  }

  private distance(place: Place, now: number) {
    const eye = eyeNow(this.core,now);
    return eye ? Math.hypot(eye.position[0]-place.position[0], eye.position[1]-place.position[2]) : null;
  }

  tick(): void {
    const core = this.core;
    const now = this.clock.now();
    const q = core.docking;
    if (!q && !this.standby) return;
    if (core.stopped || core.open() || core.planning || core.finding || core.idlePeek || core.directives.shown()) return this.drop();
    // 녹화 모드(영상 시각 걷기)는 폰 격자 점으로 본다. 실시간은 폰 눈 거리다
    const recorded = this.o.stations?.recordedGridEye?.() ?? null;
    if (!q) {
      if (this.standby && (recorded ? !onPoint(recorded,this.standby) : (this.distance(this.standby,now) ?? Infinity) > STATION_NEAR_M)) this.standby = null;
      return;
    }
    if (now - q.startedAt >= DOCK.totalMs) {
      if (q.charging) this.o.events.thought?.(DOCK_TEXT.gaveUp,q.decision);
      return this.drop();
    }
    if (!q.target) {
      if (now - q.startedAt < DOCK.lookMs) return;
      const destination = returnTarget(this.context(now), this.o.stations?.map?.() ?? null, this.o.layout.dock?.() ?? null);
      if (!destination) return;
      const place = destination.kind === "dock" ? {id:"dock",label:DOCK_TEXT.label,position:destination.position,look:null}
        : this.o.stations?.target(destination.id);
      if (!place) return;
      this.o.events.thought?.(userWhere(this.o.state.view()),q.decision);
      q.target = place;
      q.charging = destination.kind === "dock";
      q.phase = "go";
      this.departed = q.decision;
    }
    const target = q.target;
    const near = q.charging ? DOCK.nearM : STATION_NEAR_M;
    const distance = this.distance(target,now);
    const nav=q.charging?undefined:core.walk(q.id,{id:target.id,label:target.label,position:target.position},true);
    const atStand = nav ? nav.arrived : distance !== null && distance <= near;
    if (recorded && !q.charging) {
      if (onPoint(recorded,target)) { this.o.events.log?.(`대기 자리 도착 ${target.id}: grid`); return this.arrived(); }
    } else {
      const since = this.reach.since(q.id, atStand, now);
      const rule = since !== null ? stationSeen(core,target,near,now,since) : null;
      if (rule) { this.reach.forget(q.id); this.o.events.log?.(`대기 자리 도착 ${target.id}: ${rule}`); return this.arrived(); }
    }
    const line = idleLine(core,q);
    if (this.blocked()) return line.clear();
    const vision = nav?.vision??VISION_TEXT.distance(target.label,distance);
    if (!q.sent) {
      const sent: PlannedCommand = {type:"command", id:q.id, step:`${q.id}:1`, kind:"go", near_m:near, ...(nav?{guide:nav.guide}:{}), target:{id:target.id,label:target.label,position:target.position,...(target.look?{look:target.look.position}:{})}, speak:true, vision,
        text:q.charging ? DOCK_TEXT.command : DOCK_TEXT.stationCommand(josa(target.label,"으로/로"),target.look?.label ? josa(target.look.label,"을/를") : null),
        choices:q.charging ? [{id:STEP_DONE.id,label:STEP_DONE.label}] : []};
      sendLine(line,sent,now);
      this.o.events.thought?.(q.charging ? DOCK_TEXT.going : DOCK_TEXT.stationGoing(josa(target.label,"으로/로")),q.decision);
    } else if(nav && nav.guide?.revision!==q.sent.guide?.revision) line.show({...q.sent,vision,guide:nav.guide,speak:false});
    else refreshLine(core,line,q.sent,vision,now);
  }

  arrived(): void {
    const q = this.core.docking;
    if (!q?.target) return;
    const place = q.target;
    this.drop();
    if (!q.charging) this.standby = place;
    this.o.events.thought?.(q.charging ? DOCK_TEXT.docked : DOCK_TEXT.standing(place.label),q.decision);
  }

  busy(): boolean {
    const q = this.core.docking;
    if (!q || this.core.stopped) return false;
    return q.charging || !!q.target;
  }

  drop(): void {
    const q = this.core.docking;
    if (q) idleLine(this.core,q).clear();
    this.core.docking = null;
    this.standby = null;
  }

  private blocked(): boolean {
    return !this.core.start.phoneOk() || !!this.o.phone.approvalsWaiting?.() || !!this.o.phone.talking?.();
  }
}

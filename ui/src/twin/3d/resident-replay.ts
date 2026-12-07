import * as THREE from "three";
import type { TwinEngine } from "./engine";
import { residentPlacement, residentSeatOffset, type ResidentPlacement, type ResidentPose } from "./resident";

export const TAKE09_FILM = "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594";

type Geometry = Pick<TwinEngine, "find" | "anchor">;
type Point = readonly [number, number];
type Frame = {placement: ResidentPlacement | null; seatId?: string; seatPull?: number; focusSeat?: string; label?: string};
export type ResidentTrack = (ms: number) => Frame;

const CHAIR = "dining_chair_78d2a498";
const SOFA = "sofa_a848b595";
const EAST = Math.PI / 2;
const DINING_SIT = {step:9550, lower:10040, settle:11060, end:11367};
const DINING_RISE = {prepare:25040, lift:25700, step:26830, end:27400};
const CHAIR_PULL_M = .21;
const SOFA_SIT = {start:35900,end:37300};
const empty: Frame = {placement:null};
const floor = (at: Point, heading: number): ResidentPose => ({kind:"standing",at:[at[0],0,at[1]],heading});
const xz = ({at}: ResidentPose): Point => [at[0],at[2]];

function seat(engine: Geometry, id: string, seatKind: "dining_chair" | "sofa") {
  const pose = residentPlacement(engine,{id,seatKind,posture:"seated",label:""},null);
  return pose?.kind === "seated" ? pose : null;
}

function headingBetween(from: number, to: number, weight: number) {
  return from + Math.atan2(Math.sin(to-from),Math.cos(to-from))*weight;
}

function walking(from: ResidentPose, waypoints: readonly Point[], to: ResidentPose, sidestep = false) {
  const points = [xz(from), ...waypoints, xz(to)].map(([x,z]) => new THREE.Vector3(x,0,z));
  const path = new THREE.CurvePath<THREE.Vector3>();
  let edge = points[0]!;
  for (let i = 1; i < points.length - 1; i++) {
    const corner = points[i]!;
    const before = edge.clone().sub(corner);
    const after = points[i+1]!.clone().sub(corner);
    const first = corner.clone().add(before.setLength(Math.min(.28,before.length()/2)));
    const last = corner.clone().add(after.setLength(Math.min(.28,after.length()/2)));
    path.add(new THREE.LineCurve3(edge,first));
    path.add(new THREE.QuadraticBezierCurve3(first,corner,last));
    edge = last;
  }
  path.add(new THREE.LineCurve3(edge,points[points.length-1]!));
  const length = path.getLength();
  return (progress: number): Frame => {
    // Smooth the first and last few steps so the root and rotation start from rest.
    const ramp = .12;
    const moving = progress < ramp ? progress * progress / (2 * ramp)
      : progress > 1 - ramp ? 1 - ramp - (1 - progress) ** 2 / (2 * ramp) : progress - ramp / 2;
    const t = moving / (1-ramp);
    const p = path.getPoint(t);
    const tangent = path.getTangent(t);
    const distance = length*t;
    const weight = THREE.MathUtils.smoothstep(Math.min(distance,length-distance),0,.34);
    const direction = Math.atan2(tangent.x,tangent.z);
    const turn = sidestep ? .15 : 1;
    const heading = distance < length/2
      ? headingBetween(from.heading,direction,turn*THREE.MathUtils.smoothstep(distance,0,.42))
      : headingBetween(to.heading,direction,turn*THREE.MathUtils.smoothstep(length-distance,0,.42));
    return {label:"걷는 중",placement:{kind:"walking",at:[p.x,0,p.z],heading,distance,weight,
      stepHeading:sidestep ? direction : undefined}};
  };
}

function changeSeat(seated: ResidentPose, standing: ResidentPose, progress: number, rising: boolean): Frame {
  const stand = rising ? progress : 1-progress;
  const shift = THREE.MathUtils.smoothstep(stand,0,1);
  return {
    label:rising ? "일어서는 중" : "앉는 중",
    placement:{
      kind:rising ? "rising" : "sitting", heading:seated.heading, progress,
      at:[
        THREE.MathUtils.lerp(seated.at[0],standing.at[0],shift),
        residentSeatOffset(seated)*(1-shift),
        THREE.MathUtils.lerp(seated.at[2],standing.at[2],shift),
      ],
    },
  };
}

/** The source film supplies the motion intervals. The home's furniture and clear aisles supply estimated world positions. */
export function take09ResidentTrack(engine: Geometry, {film,home}: {film:string; home:string}): ResidentTrack | null {
  if (film !== TAKE09_FILM || home !== "mokryeon_180b") return null;
  const chair = seat(engine,CHAIR,"dining_chair");
  const sofa = seat(engine,SOFA,"sofa");
  if (!chair || !sofa) return null;

  const dining: ResidentPose = {...chair,at:[chair.at[0]-.035,chair.at[1],chair.at[2]+.075]};
  const diningEntry = floor([dining.at[0]-.04,dining.at[2]-.60],dining.heading);
  const diningExit = floor([dining.at[0]-.04,dining.at[2]+.55],dining.heading);
  const chairFront = floor([dining.at[0]+.20,dining.at[2]],dining.heading);
  const stepIn = walking(diningEntry,[[chairFront.at[0],diningEntry.at[2]+.08]],chairFront,true);
  const stepOut = walking(chairFront,[[chairFront.at[0]-.035,diningExit.at[2]-.09]],diningExit,true);
  const diningSeat = (pull: number): ResidentPose => ({...dining,
    at:[dining.at[0]-pull,dining.at[1],dining.at[2]],
    feet:{center:[chairFront.at[0]+.096-.43*pull,.088,dining.at[2]],spread:.1,stride:.008},
  });
  const diningLoad = (progress: number, rising: boolean): Frame => {
    const seat = diningSeat(CHAIR_PULL_M);
    const standing = rising ? progress : 1-progress;
    const towardFront = THREE.MathUtils.smoothstep(standing,0,1);
    return {seatPull:CHAIR_PULL_M,label:rising ? "일어서는 중" : "앉는 중",placement:{
      kind:rising ? "rising" : "sitting", heading:dining.heading, progress, feet:seat.feet,
      at:[THREE.MathUtils.lerp(seat.at[0],chairFront.at[0],towardFront)-.055*Math.sin(Math.PI*towardFront),
        residentSeatOffset(seat)*(1-towardFront), dining.at[2]],
    }};
  };
  const sofaFront = floor([sofa.at[0]+.69,sofa.at[2]],sofa.heading);
  const walkToChair = walking(floor([6.71,2.57],EAST),[[8.42,2.64]],diningEntry);

  // Two armchairs sit in front of the sofa. The film shows the resident going around the pair.
  const pastArmchairs: Point[] = [[10.29,6.57],[10.31,8.85],[8.35,8.85]];
  const walkToSofa = walking(diningExit,pastArmchairs,sofaFront);
  const walkAway = walking(sofaFront,[[8.35,8.85],[10.31,8.85],[10.35,7.55]],floor([11,6.48],2.6));

  // Source review at 1.8–7.9 s (arrive), 9.55–11.367 s (dining sit), 25.7–27.4 s (rise), 28.9–37.3 s (walk/sofa sit),
  // and 98.4–105 s (rise and leave view). Empty viewing area is independently reviewed at 108.517 s.
  const at = (ms: number): Frame => {
    if (!Number.isFinite(ms) || ms < 1800 || ms >= 105000) return empty;
    if (ms < 7900) return walkToChair((ms-1800)/6100);
    // The baked gap is 9.6 cm. Moving the chair back opens space for planted feet before the hips lower or rise.
    const entryPull = CHAIR_PULL_M*THREE.MathUtils.smoothstep(ms,9220,9780);
    if (ms < DINING_SIT.step) return {placement:diningEntry,seatPull:entryPull,focusSeat:CHAIR,label:"식탁 옆 · 서 있음"};
    if (ms < DINING_SIT.lower) return {...stepIn((ms-DINING_SIT.step)/(DINING_SIT.lower-DINING_SIT.step)),
      seatPull:entryPull,focusSeat:CHAIR};
    if (ms < DINING_SIT.settle) return {...diningLoad((ms-DINING_SIT.lower)/(DINING_SIT.settle-DINING_SIT.lower),false),focusSeat:CHAIR};
    if (ms < DINING_SIT.end) {
      const seatPull = CHAIR_PULL_M*(1-THREE.MathUtils.smoothstep(ms,DINING_SIT.settle,DINING_SIT.end));
      const seated = diningSeat(seatPull);
      return {seatPull,focusSeat:CHAIR,label:"앉는 중",placement:{...seated,kind:"sitting",progress:1,
        at:[seated.at[0],residentSeatOffset(seated),seated.at[2]]}};
    }
    if (ms < DINING_RISE.lift) {
      const seatPull = CHAIR_PULL_M*THREE.MathUtils.smoothstep(ms,DINING_RISE.prepare,DINING_RISE.lift);
      return {placement:diningSeat(seatPull),seatPull,focusSeat:CHAIR,label:"식탁 의자 · 앉음"};
    }
    if (ms < DINING_RISE.step) return {...diningLoad((ms-DINING_RISE.lift)/(DINING_RISE.step-DINING_RISE.lift),true),focusSeat:CHAIR};
    if (ms < DINING_RISE.end) return {...stepOut((ms-DINING_RISE.step)/(DINING_RISE.end-DINING_RISE.step)),seatPull:CHAIR_PULL_M,focusSeat:CHAIR};
    if (ms < 28900) return {placement:diningExit,focusSeat:CHAIR,label:"식탁 옆 · 서 있음"};
    if (ms < 35450) return walkToSofa((ms-28900)/6550);
    if (ms < SOFA_SIT.start) return {placement:sofaFront,focusSeat:SOFA,label:"소파 앞 · 서 있음"};
    if (ms < SOFA_SIT.end) return {
      ...changeSeat(sofa,sofaFront,(ms-SOFA_SIT.start)/(SOFA_SIT.end-SOFA_SIT.start),false),
      focusSeat:SOFA,
    };
    if (ms < 98400) return {placement:sofa,focusSeat:SOFA,
      label:ms >= 49000 && ms < 89000 ? "소파 · 마지막 관찰 위치" : "소파 · 앉음"};
    if (ms < 100000) return {...changeSeat(sofa,sofaFront,(ms-98400)/1600,true),focusSeat:SOFA};
    return walkAway((ms-100000)/5000);
  };
  return ms => {
    const frame = at(ms);
    return ms >= 1800 && ms < 30000 ? {...frame,seatId:CHAIR,
      seatPull:frame.seatPull ?? (ms >= DINING_RISE.end ? CHAIR_PULL_M : 0)} : frame;
  };
}

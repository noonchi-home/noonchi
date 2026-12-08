import { MathUtils } from "three";
import { TAKE09_WORK_HEADINGS } from "../../../../src/shared/take09-calibration.ts";
import type { TwinEngine } from "./engine";
import type { TwinCup } from "./ObservedCup";
import type { TwinEvidence } from "./observations";
import { TAKE09_FILM } from "./resident-replay";
import type { SurfaceLocation } from "./surface-contact";
import type { CupReach } from "./cloid-reach";
import type { ResidentCupMotion } from "./resident";
import { DINING_MUG_YAW } from "./mug";

export type CupGrip = {holder:"resident" | "cloid"};
type Geometry = Pick<TwinEngine, "contactPoints"> & Partial<Pick<TwinEngine, "cupGrip">>;
type Cup = Pick<TwinCup, "id" | "subject" | "support" | "surface">;
type SurfacePlacement = {cup: Cup; at: [number, number, number]; yaw?:number};
type CupPlacement = {cup: Cup | {subject:string; holder:CupGrip["holder"]}; at: [number, number, number]};
type Evidence = Pick<TwinEvidence, "cups" | "residentReplay" | "grip" | "gripSubject">;
const CUP_CONTACT_LIMIT = 16;
export const REVIEWED_CUP = "cup_1";
const FIRST_REST = 7300;
const DRINKING_LIFT = 19100;
const DRINKING_REST = 23933;
const TRANSPORT_LIFT = 59550;
const SINK_RELEASE = 75233;

const reviewedTable = {
  cup:{id:"dining_table_978b20c7",subject:REVIEWED_CUP,support:"dining_table",surface:"top"},
  // The base sits near the dark inset corner beside the occupied long edge and living-room end.
  location:[.32,.82],
} satisfies {cup:Cup; location:SurfaceLocation};
const reviewedBasin = {
  cup:{id:"sink_counter_kitchen",subject:REVIEWED_CUP,support:"sink_counter",surface:"basin"},
  // The original shows the base forward and to the operator's left of the main drain.
  location:[.66,.68],
} satisfies {cup:Cup; location:SurfaceLocation};
const reviewedIntervals = [
  {from:FIRST_REST,until:DRINKING_LIFT,placement:reviewedTable},
  {from:DRINKING_REST,until:TRANSPORT_LIFT,placement:reviewedTable},
  {from:SINK_RELEASE,until:Infinity,placement:reviewedBasin},
];

export function reviewedCupTime({residentReplay}: Evidence) {
  if (residentReplay?.film === TAKE09_FILM && residentReplay.home === "mokryeon_180b" &&
      Number.isFinite(residentReplay.ms)) return residentReplay.ms;
}

export function reviewedCupGrip(evidence: Evidence): CupGrip | null {
  const ms = reviewedCupTime(evidence);
  if (ms === undefined) return null;
  if (ms >= 2300 && ms < FIRST_REST) return {holder:"resident"};
  if (ms >= DRINKING_LIFT && ms < DRINKING_REST) return {holder:"resident"};
  return ms >= TRANSPORT_LIFT && ms < SINK_RELEASE ? {holder:"cloid"} : null;
}

/**
 * The cup in a hand. A reviewed film has its own timing. Otherwise the observed grip of the camera holder,
 * whose view is the robot's eye: the robot carries the cup.
 */
export function cupGripOf(evidence: Evidence): {subject: string; grip: CupGrip} | null {
  const reviewed = reviewedCupGrip(evidence);
  if (reviewed) return {subject:REVIEWED_CUP,grip:reviewed};
  if (reviewedCupTime(evidence) !== undefined || !evidence.grip) return null;
  return {subject:evidence.gripSubject ?? "cup",grip:{holder:"cloid"}};
}

export function reviewedResidentCup(engine: Geometry, ms: number | undefined): ResidentCupMotion | undefined {
  if (ms === undefined || ms < 18100 || ms >= 24800) return undefined;
  const {cup,location} = reviewedTable;
  const [table] = engine.contactPoints(cup.id,cup.surface,1,location);
  if (!table) return undefined;
  const smooth = (from: number, until: number) => MathUtils.smoothstep(ms,from,until);
  return {table,
    reach:smooth(18100,DRINKING_LIFT)*(1-smooth(DRINKING_REST,24800)),
    lift:smooth(DRINKING_LIFT,20170)*(1-smooth(22550,DRINKING_REST)),
    tilt:smooth(19660,20520)*(.53+.25*smooth(20700,21700))*(1-smooth(22420,23200)),
  };
}

export function resolveCupSurfaces(engine: Geometry, evidence: Evidence): SurfacePlacement[] {
  const ms = reviewedCupTime(evidence);
  const observed = evidence.cups ?? [];
  const placements = observed.filter(cup => ms === undefined || (cup.subject !== REVIEWED_CUP && cup.subject !== "cup")).flatMap(cup => {
    const points = engine.contactPoints(cup.id,cup.surface,CUP_CONTACT_LIMIT);
    if (!points.length) return [];
    const id = /^cup_(\d+)$/.exec(cup.subject)?.[1];
    const count = BigInt(points.length);
    const index = id ? Number((BigInt(id) + count - 1n) % count) : 0;
    const at = points[index];
    return at ? [{cup,at}] : [];
  });
  if (ms !== undefined) {
    const placement = reviewedIntervals.find(({from,until}) => from <= ms && ms < until)?.placement;
    if (placement) {
      const {cup,location} = placement;
      const [at] = engine.contactPoints(cup.id,cup.surface,1,location);
      if (at) return [{cup,at,yaw:placement === reviewedTable ? DINING_MUG_YAW : 0},...placements];
    }
  }
  return placements;
}

export function resolveCupPlacements(engine: Geometry, evidence: Evidence): CupPlacement[] {
  const placements = resolveCupSurfaces(engine,evidence);
  const held = cupGripOf(evidence);
  const at = held && engine.cupGrip?.(held.grip.holder);
  return held && at ? [{cup:{subject:held.subject,holder:held.grip.holder},at},...placements] : placements;
}

type ReachKey = readonly [atMs:number, outside:number, lift:number, weight:number];
const pickup: ReachKey[] = [
  [57550,.32,.11,0], [58200,.32,.11,1], [58850,0,.04,1], [59080,0,0,1],
  [59600,0,0,1], [60150,0,.16,1], [60850,.16,.16,1], [61650,.16,.09,0],
];
const setdown: ReachKey[] = [
  [73460,.32,.26,0], [73950,.32,.26,1], [74680,0,.26,1], [75180,0,0,1],
  [75280,0,0,1], [75930,0,.26,1], [76630,.32,.26,1], [77380,.32,.26,0],
];

export function reviewedCloidCarry(ms: number | undefined): boolean {
  return ms !== undefined && ms >= pickup[0]![0] && ms <= setdown.at(-1)![0];
}

export function reviewedCloidCupYaw(ms: number | undefined, chassisYaw: number): number {
  if (ms === undefined) return 0;
  const carried = DINING_MUG_YAW + MathUtils.degToRad(TAKE09_WORK_HEADINGS.table - chassisYaw);
  const shortest = MathUtils.euclideanModulo(carried + Math.PI,2 * Math.PI) - Math.PI;
  return MathUtils.lerp(shortest,0,MathUtils.smoothstep(ms,setdown[0]![0],setdown[2]![0]));
}

export function reviewedCloidReach(engine: Geometry, ms: number | undefined): CupReach | undefined {
  if (ms === undefined) return undefined;
  if (ms >= pickup.at(-1)![0] && ms <= setdown[0]![0]) return {kind:"carry"};
  const work = [{keys:pickup,placement:reviewedTable}, {keys:setdown,placement:reviewedBasin}]
    .find(({keys}) => keys[0]![0] < ms && ms <= keys.at(-1)![0]);
  if (!work) return undefined;
  const {keys,placement:{cup,location}} = work;
  const next = keys.findIndex(key => key[0] >= ms);
  if (next < 1) return undefined;
  const a = keys[next-1]!, b = keys[next]!;
  const [at] = engine.contactPoints(cup.id,cup.surface,1,location);
  if (!at) return undefined;
  const t = MathUtils.smoothstep(ms,a[0],b[0]);
  const from = ms > pickup.at(-2)![0] && ms <= SINK_RELEASE ? "carry" : "idle";
  return {
    kind:"surface", at, surface:cup.surface, from,
    outside:MathUtils.lerp(a[1],b[1],t),
    height:at[1]+MathUtils.lerp(a[2],b[2],t),
    weight:MathUtils.lerp(a[3],b[3],t),
  };
}

import { MathUtils } from "three";
import type { TwinEngine } from "./engine";
import type { TwinCup } from "./ObservedCup";
import type { TwinEvidence } from "./observations";
import { TAKE09_FILM } from "./resident-replay";
import type { SurfaceLocation } from "./surface-contact";
import type { CupReach } from "./cloid-reach";

export type CupGrip = {holder:"resident"; lift?:number} | {holder:"cloid"};
type Geometry = Pick<TwinEngine, "contactPoints"> & Partial<Pick<TwinEngine, "cupGrip">>;
type Cup = Pick<TwinCup, "id" | "subject" | "support" | "surface">;
type SurfacePlacement = {cup: Cup; at: [number, number, number]};
type CupPlacement = {cup: Cup | {subject:string; holder:CupGrip["holder"]}; at: [number, number, number]};
type Evidence = Pick<TwinEvidence, "cups" | "residentReplay">;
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
  if (ms >= DRINKING_LIFT && ms < DRINKING_REST) return {holder:"resident",lift:
    MathUtils.smoothstep(ms,DRINKING_LIFT,20100)*(1-MathUtils.smoothstep(ms,22600,DRINKING_REST))};
  return ms >= TRANSPORT_LIFT && ms < SINK_RELEASE ? {holder:"cloid"} : null;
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
      if (at) return [{cup,at},...placements];
    }
  }
  return placements;
}

export function resolveCupPlacements(engine: Geometry, evidence: Evidence): CupPlacement[] {
  const placements = resolveCupSurfaces(engine,evidence);
  const grip = reviewedCupGrip(evidence);
  const at = grip && engine.cupGrip?.(grip.holder);
  return grip && at ? [{cup:{subject:REVIEWED_CUP,holder:grip.holder},at},...placements] : placements;
}

type ReachKey = readonly [atMs:number, outside:number, lift:number, weight:number];
const pickup: ReachKey[] = [
  [57550,.38,.11,0], [58200,.38,.11,1], [58950,0,.11,1], [59500,0,0,1],
  [59600,0,0,1], [60150,0,.16,1], [60850,.38,.16,1], [61650,.38,.11,0],
];
const setdown: ReachKey[] = [
  [73350,.38,.26,0], [73950,.38,.26,1], [74680,0,.26,1], [75180,0,0,1],
  [75280,0,0,1], [75930,0,.26,1], [76630,.38,.26,1], [77380,.38,.26,0],
];

export function reviewedCloidCarry(ms: number | undefined): boolean {
  return ms !== undefined && ms >= pickup[0]![0] && ms <= setdown.at(-1)![0];
}

export function reviewedCloidReach(engine: Geometry, ms: number | undefined): CupReach | undefined {
  if (ms === undefined) return undefined;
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
  return {
    at, surface:cup.surface,
    outside:MathUtils.lerp(a[1],b[1],t),
    height:at[1]+MathUtils.lerp(a[2],b[2],t),
    weight:MathUtils.lerp(a[3],b[3],t),
  };
}

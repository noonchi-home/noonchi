import type { TwinEngine } from "./engine";
import type { TwinCup } from "./ObservedCup";
import type { TwinEvidence } from "./observations";
import { TAKE09_FILM } from "./resident-replay";
import type { SurfaceLocation } from "./surface-contact";

type Geometry = Pick<TwinEngine, "contactPoints">;
type Cup = Pick<TwinCup, "id" | "subject" | "support" | "surface">;
type CupPlacement = {cup: Cup; at: [number, number, number]};
type Evidence = Pick<TwinEvidence, "cups" | "residentReplay">;
const CUP_CONTACT_LIMIT = 16;

const reviewedTable = {
  cup:{id:"dining_table_978b20c7",subject:"cup_1",support:"dining_table",surface:"top"},
  // The base sits near the dark inset corner beside the occupied long edge and living-room end.
  location:[.32,.82],
} satisfies {cup:Cup; location:SurfaceLocation};
const reviewedBasin = {
  cup:{id:"sink_counter_kitchen",subject:"cup_1",support:"sink_counter",surface:"basin"},
  // The original shows the base forward and to the operator's left of the main drain.
  location:[.66,.68],
} satisfies {cup:Cup; location:SurfaceLocation};
const reviewedIntervals = [
  {from:7300,until:19100,placement:reviewedTable},
  {from:23933,until:59550,placement:reviewedTable},
  {from:75233,until:Infinity,placement:reviewedBasin},
];

export function resolveCupPlacements(engine: Geometry, evidence: Evidence): CupPlacement[] {
  const replay = evidence.residentReplay;
  const reviewed = replay?.film === TAKE09_FILM && replay.home === "mokryeon_180b" && Number.isFinite(replay.ms);
  const observed = evidence.cups ?? [];
  const placements = observed.filter(cup => !reviewed || (cup.subject !== "cup_1" && cup.subject !== "cup")).flatMap(cup => {
    const points = engine.contactPoints(cup.id,cup.surface,CUP_CONTACT_LIMIT);
    if (!points.length) return [];
    const id = /^cup_(\d+)$/.exec(cup.subject)?.[1];
    const count = BigInt(points.length);
    const index = id ? Number((BigInt(id) + count - 1n) % count) : 0;
    const at = points[index];
    return at ? [{cup,at}] : [];
  });
  if (reviewed) {
    const placement = reviewedIntervals.find(({from,until}) => from <= replay.ms && replay.ms < until)?.placement;
    if (placement) {
      const {cup,location} = placement;
      const [at] = engine.contactPoints(cup.id,cup.surface,1,location);
      if (at) return [{cup,at},...placements];
    }
  }
  return placements;
}

import type { SceneRelation } from "../../../src/contract/observe";
import { FACT_FRESH_MS, STATES } from "../../../src/world/vocab";
import type { TwinCup } from "../twin";
import type { HomeIndex } from "./home";

type CupReading = { kind: "placed"; support: TwinCup["support"]; surface: TwinCup["surface"]; id?: string; fact: TwinCup["fact"]; placedAt?: number }
  | { kind: "held"; grip: boolean }
  | { kind: "elsewhere" | "unknown" };

export type CupSample = CupReading & { subject: string; at: number; capturedAt: number | null };
export type CupSamples = ReadonlyMap<string, CupSample>;

const cupName = /^cup(?:_\d+)?$/;
const unseen = "";
const rank = { unknown: 0, placed: 1, held: 2, elsewhere: 3 };
const otherPlaces = new Set(Object.entries(STATES).filter(([key, state]) =>
  state.facet === "place" && key !== "on_table" && key !== "in_sink").map(([key]) => key));

function latestCup(previous: CupSample | undefined, next: CupSample): CupSample {
  if (!previous) return next;
  if (next.at < previous.at) return previous;
  if (next.kind === "placed" && previous.kind === "placed" && next.support === previous.support && next.surface === previous.surface &&
      (!next.id || !previous.id || next.id === previous.id)) {
    const newest = next.at > previous.at || (next.at === previous.at && (!previous.id || next.id)) ? next : previous;
    return {...newest,placedAt:Math.min(next.placedAt ?? next.at,previous.placedAt ?? previous.at)};
  }
  if (next.at > previous.at) return next;
  if (rank[next.kind] !== rank[previous.kind]) return rank[next.kind] > rank[previous.kind] ? next : previous;
  if (next.kind === "placed" && previous.kind === "placed") {
    if (next.support !== previous.support || (next.id && previous.id && next.id !== previous.id)) {
      return {...next,kind:"elsewhere"};
    }
    if (next.surface !== previous.surface && next.fact.kind !== previous.fact.kind) return next.fact.kind === "relation" ? next : previous;
    if (previous.id && !next.id) return previous;
  }
  if (next.kind === "held" && previous.kind === "held" && previous.grip) return previous;
  return next;
}

export function mergeCups(previous: CupSamples | undefined, next: readonly CupSample[]): CupSamples | undefined {
  if (!next.length) return previous;
  const byCup = new Map(previous);
  for (const sample of next) byCup.set(sample.subject,latestCup(byCup.get(sample.subject),sample));
  return byCup;
}

export function sceneCups(relations: readonly SceneRelation[], at: number, capturedAt: number | null, closer: boolean): CupSample[] {
  const subjects = new Set<string>();
  const samples: CupSample[] = [];
  for (const r of relations) {
    if (r.relation === "holding" && cupName.test(r.object)) {
      subjects.add(r.object);
      samples.push({at,capturedAt,subject:r.object,kind:"held",grip:r.subject === "camera_holder"});
    }
    if (!cupName.test(r.subject)) continue;
    subjects.add(r.subject);
    const time = {at,capturedAt,subject:r.subject};
    if (r.relation === "placed_on" || r.relation === "inside") {
      const support = /^sink(?:_counter)?(?:_\d+)?$/.test(r.object) ? "sink_counter"
        : r.relation === "placed_on" && /^dining_table(?:_\d+)?$/.test(r.object) ? "dining_table" : null;
      samples.push(support ? {...time,kind:"placed",support,surface:r.relation === "inside" ? "basin" : "top",
        fact:{kind:"relation",relation:r}} : {...time,kind:"elsewhere"});
    } else if (r.relation === "not_visible" || r.relation === "vision_unknown" || otherPlaces.has(r.relation)) {
      samples.push({...time,kind:"elsewhere"});
    }
  }
  if (!closer && !subjects.size) samples.push({at,capturedAt,subject:unseen,kind:"unknown"});
  return samples;
}

export function worldCup(subject: string, surface: string | null, place: string, at: number, capturedAt: number): CupSample {
  const time = {at,capturedAt,subject};
  if (place === "in_hand") return {...time,kind:"held",grip:false};
  if (place === "on_table" && !surface) return {...time,kind:"unknown"};
  if (place === "on_table" || place === "in_sink" || (place === "on_counter" && surface)) return {...time,kind:"placed",id:surface ?? undefined,
    support:place === "on_table" ? "dining_table" : "sink_counter",surface:place === "in_sink" ? "basin" : "top",fact:{kind:"place",subject,value:place}};
  return {...time,kind:"elsewhere"};
}

export function cupEvidence(input: CupSamples | undefined, home: HomeIndex, now: number, recording = false) {
  const cleared = input?.get(unseen)?.at ?? -Infinity;
  const samples = [...input?.values() ?? []].filter(s => s.subject !== unseen && s.at >= cleared && s.at <= now && now - s.at < FACT_FRESH_MS);
  const generic = samples.find(s => s.subject === "cup");
  const named = samples.filter(s => s.subject !== "cup");
  const [only] = named;
  // A generic scene label can corroborate a single tracked cup. With several IDs it cannot identify one.
  const current = !generic || !only ? samples : named.length === 1 ? [{...latestCup(only,generic),subject:only.subject}] : named;
  current.sort((a,b) => b.at - a.at || a.subject.localeCompare(b.subject));
  const cups = current.flatMap((sample): (TwinCup & {placedAt: number})[] => {
    if (sample.kind !== "placed") return [];
    const candidates = sample.id ? [sample.id] : [...home.objects.keys()];
    const supports = candidates.filter(id => home.objects.get(id)?.type === sample.support);
    const [id] = supports;
    return supports.length === 1 && id ? [{id,subject:sample.subject,support:sample.support,surface:sample.surface,
      fact:sample.fact,capturedAt:sample.capturedAt,offsetMs:recording ? sample.at : undefined,placedAt:sample.placedAt ?? sample.at}] : [];
  });
  const gripped = current.find(sample => sample.kind === "held" && sample.grip);
  return {cups,cup:cups[0] ?? null,grip:!!gripped,gripSubject:gripped?.subject ?? null};
}

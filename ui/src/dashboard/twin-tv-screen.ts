import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import type { HomeIndex } from "./home";
import type { SessionPoint } from "./manual-timeline";
import { isPowerReadback, type LiveTwinPower } from "./twin-signals";

type Power = "on" | "off";
type Reading = { at: number; power: Power };
type Sight = Reading & { subject: string; room: string };
export type ScreenSight = ReadonlyMap<string, Sight>;

function tvSight(relation: SceneRelation, at: number): Sight | null {
  if (!/^tv(?:_[a-f0-9]+)?$/.test(relation.subject)) return null;
  if (relation.relation !== "turned_on" && relation.relation !== "turned_off") return null;
  return {at,subject:relation.subject,room:relation.place,power:relation.relation === "turned_on" ? "on" : "off"};
}

export function updateScreenSight(previous: ScreenSight | undefined, relations: readonly SceneRelation[], at: number): ScreenSight | undefined {
  let next: Map<string,Sight> | undefined;
  for (const row of relations) {
    const sight = tvSight(row,at);
    if (!sight) continue;
    const key = sight.subject + " " + sight.room;
    if (at <= ((next ?? previous)?.get(key)?.at ?? -Infinity)) continue;
    next ??= new Map(previous);
    next.set(key,sight);
  }
  return next ?? previous;
}

function screenMatch(sight: Sight, television: string, home: HomeIndex): boolean {
  if (sight.subject === television) return true;
  if (!/^tv(?:_\d+)?$/.test(sight.subject)) return false;
  const room = sight.room === "living_room" ? "living" : sight.room;
  const targets = [...home.objects].filter(([id,object]) => object.type === "tv" &&
    (!room || room === "unknown" || home.roomOf(id) === room));
  return targets.length === 1 && targets[0]?.[0] === television;
}

export function liveTvScreen(television: string, home: HomeIndex, power: LiveTwinPower | undefined, vision: ScreenSight | undefined): Power | null {
  const readback = power?.get(television);
  let latest: Reading | undefined = readback && {at:readback.last,power:readback.transition.power};
  for (const sight of vision?.values() ?? []) {
    if (sight.at > (latest?.at ?? -Infinity) && screenMatch(sight,television,home)) latest = sight;
  }
  return latest?.power ?? null;
}

export function recordedTvScreen({rows, points, television, sha, ms}: {
  rows: readonly StoredNodeDelivery[]; points: readonly SessionPoint[];
  television: string; sha: string; ms: number;
}): Power | null {
  let latest: Reading | undefined;
  for (const point of points) {
    const readback = point.delivery;
    if (!readback || readback.device_id !== television || !isPowerReadback(readback) || !point.playback) continue;
    const availableAt = Math.round(point.playback.seconds * 1000);
    if (availableAt > ms) continue;
    const source = readback.recording;
    if (source && source.ref.replace(/^sha256:/, "") !== sha) continue;
    const at = source?.offsetMs ?? availableAt - Math.max(0,readback.received_ms - (readback.observed_ms ?? readback.received_ms));
    if (at <= ms && at >= (latest?.at ?? -Infinity)) latest = {at,power:readback.power};
  }
  for (const row of rows) {
    const source = row.recording;
    if (row.topic !== "/perception/scene" || !source || source.ref.replace(/^sha256:/, "") !== sha ||
        source.offsetMs > ms || source.offsetMs <= (latest?.at ?? -Infinity)) continue;
    for (const relation of row.relations ?? []) {
      const sight = tvSight(relation,source.offsetMs);
      if (sight && (sight.subject === television || /^tv(?:_\d+)?$/.test(sight.subject))) {
        latest = sight;
        break;
      }
    }
  }
  return latest?.power ?? null;
}

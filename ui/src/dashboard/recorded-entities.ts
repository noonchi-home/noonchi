import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { OBJECT_NAME } from "../../../src/world/labels";
import { lastWhere } from "./manual-timeline";
import { WORDS } from "./words";

const W = WORDS.manual;
export type RecordedSpot = { object: string } | { zone: "dining_seat" | "sofa_watch" } | { position: [number,number]; height?: number };
export type RecordedEntity = {
  id: "tv" | "seat" | "resident" | "detection" | "robot" | "cup" | "cup-last-place" | `object-${string}`;
  label: string;
  actorLabel?: string;
  spot: RecordedSpot;
};
export type RecordedLocation = Pick<RecordedEntity, "id" | "spot">;
export interface FilmClock { url: string; seconds: number }

const refOf = (ref: string) => ref.replace(/^sha256:/, "");
function placeOf(signal: ManualObservation["signal"]): RecordedSpot | undefined {
  switch (signal) {
    case "cup_in_sink": return {object:"sink"};
    case "cup_on_table": case "cup_missing_on_return": return {object:"table"};
    default: return undefined;
  }
}

/** A newer confirmed move can also clear the fixed pin while the cup is held or out of view. */
function observedCupPlace(row: StoredNodeDelivery | undefined, observation: ManualObservation, run?: string) {
  const cup = row?.spatial?.objects.find(o => o.cls === "cup" && o.id === observation.target);
  const proof = cup?.status === "gone" && cup.gone ? cup.gone : cup?.place;
  if (!row || !cup || !proof || proof.videoRun !== run || refOf(proof.ref) !== refOf(observation.evidence.ref) ||
      proof.offsetMs <= observation.evidence.offsetMs || row.observed_ms === undefined || proof.at_ms > row.observed_ms) return;
  if (row.recording ? refOf(row.recording.ref) !== refOf(proof.ref) || proof.offsetMs > row.recording.offsetMs
      : !proof.ref.startsWith("live:") || proof.offsetMs !== proof.at_ms) return;
  if (cup.status === "present") {
    if (cup.place?.value === "in_sink") return "cup_in_sink";
    if (cup.place?.value === "on_table") return "cup_on_table";
  }
  return null;
}

export function recordedEntities(snapshot: Pick<ManualSnapshot,"session"|"entries"|"seq">, events: readonly StoredNodeDelivery[],
  film: FilmClock | null | undefined, frameEvents: readonly StoredNodeDelivery[] = events, television?: string | null) {
  const ref = film?.url.match(/\/([a-f0-9]{64})\.mp4$/)?.[1];
  const lastEntry = lastWhere(snapshot.entries, e => e.seq <= snapshot.seq && !!e.observation);
  const latest = lastEntry?.observation;
  const observations: ManualObservation[] = [];
  let earlierThan = Infinity;
  for (let i = snapshot.entries.length - 1; i >= 0; i--) {
    const entry = snapshot.entries[i]!;
    if (entry.seq > snapshot.seq) continue;
    const o = entry.observation;
    if (!o) continue;
    if (o.scene !== latest?.scene || (lastEntry?.videoRun && entry.videoRun !== lastEntry.videoRun) ||
        (ref && (refOf(o.evidence.ref) !== ref || (!lastEntry?.videoRun && o.evidence.offsetMs > earlierThan)))) break;
    if (ref) earlierThan = o.evidence.offsetMs;
    if (!film || o.evidence.offsetMs <= Math.round(film.seconds * 1000)) observations.push(o);
  }
  observations.reverse();
  if (lastEntry?.videoRun) observations.sort((a,b) => a.evidence.offsetMs-b.evidence.offsetMs);
  const sceneStart = observations[0]?.atMs;
  const timeline = events.filter(e => e.session === snapshot.session && e.seq <= snapshot.seq);
  const matched = film ? frameEvents.filter(e => e.session === snapshot.session && !!e.recording && refOf(e.recording.ref) === ref &&
    e.recording.offsetMs <= Math.round(film.seconds*1000)).sort((a,b) => a.recording!.offsetMs-b.recording!.offsetMs)
    : timeline.filter(e => (!e.recording || refOf(e.recording.ref) === refOf(latest?.evidence.ref ?? "")) &&
      (sceneStart === undefined || (e.observed_ms ?? e.received_ms) >= sceneStart));
  const cameraRow = lastWhere(matched, e => e.camera !== undefined);
  const camera = cameraRow?.camera_source === "estimated" ? null : cameraRow?.camera ?? null;
  const worldRow = lastWhere(matched, e => !!e.spatial);
  const spatial = worldRow?.spatial;
  const robot = lastWhere(timeline,e => e.robot_state !== undefined);
  const seat = lastWhere(observations, o => ["watching","viewer_left","viewing_area_empty","viewer_present"].includes(o.signal));
  const power = lastWhere(observations, o => o.signal === "tv_on" || o.signal === "tv_off");
  const cupPlace = lastWhere(observations, o => ["cup_on_table","cup_in_sink","cup_carried","cup_carried_by_resident","cup_missing_on_return","drinking","cup_reused"].includes(o.signal));
  const worldPlace = cupPlace && observedCupPlace(worldRow,cupPlace,lastEntry?.videoRun);
  const contents = lastWhere(observations,o => o.target === cupPlace?.target && ["cup_empty","cup_contents_unknown","cup_contains_drink"].includes(o.signal));
  const resident = lastWhere(observations, o => o.actor === "resident");
  const entities: RecordedEntity[] = [];
  const televisionId = power?.target ?? seat?.target ?? television;
  const deviceRows = film ? matched : timeline;
  const atOrAfter = (e: StoredNodeDelivery, o: ManualObservation) =>
    e.recording ? refOf(e.recording.ref) === refOf(o.evidence.ref) && e.recording.offsetMs >= o.evidence.offsetMs
      : (e.observed_ms ?? e.received_ms) >= o.atMs;
  const device = lastWhere(deviceRows,e => e.topic === "/device/changes" && !!e.power && e.device_id === televisionId && !!televisionId &&
    (!power || atOrAfter(e, power)) && (!!film || sceneStart === undefined || (e.observed_ms ?? e.received_ms) >= sceneStart));
  const tv = device?.device_id && device.power ? {id:device.device_id,value:device.power}
    : power ? {id:power.target,value:power.signal === "tv_on" ? "on" as const : "off" as const} : null;
  if (tv) {
    const sameChange = !device || (device.recording && power &&
      refOf(device.recording.ref) === refOf(power.evidence.ref) && device.recording.offsetMs === power.evidence.offsetMs);
    const actor = sameChange && power?.target === tv.id && (power.signal === "tv_on") === (tv.value === "on")
      ? power.actor : undefined;
    const actorLabel = actor === "resident" || actor === "agent"
      ? (actor === "resident" ? "사용자가 " : "로봇이 ") + (tv.value === "off" ? "끔" : "켬") : undefined;
    entities.push({id:"tv",label:"TV "+W.power[tv.value],spot:{object:tv.id},...(actorLabel && {actorLabel})});
  }
  const residentSpot = resident && (!seat || resident.atMs > seat.atMs) ? placeOf(resident.signal) : undefined;
  if (seat) {
    const ended = seat.signal === "watching" && (observations.some(o => o.target === seat.target && o.signal === "tv_off" &&
      refOf(o.evidence.ref) === refOf(seat.evidence.ref) && o.evidence.offsetMs >= seat.evidence.offsetMs) ||
      deviceRows.some(e => e.topic === "/device/changes" && e.device_id === seat.target && e.power === "off" && atOrAfter(e, seat)));
    const watching = seat.signal === "watching" && !ended;
    const occupied = watching || seat.signal === "viewer_present";
    const id = occupied && seat.actor === "resident" ? "resident" : "seat";
    const label = ended ? "시청 종료 · 자리 미확인" : occupied ? (watching ? "TV 시청 중" : "시청 자리에 사람 있음")
      : seat.signal === "viewer_left" ? "시청 자리에서 떠남" : "빈 시청 자리";
    if (id !== "resident" || !residentSpot) {
      entities.push({id,label,spot:{zone:"sofa_watch"}});
    }
  }
  if (residentSpot) entities.push({id:"resident",label:"사용자",spot:residentSpot});
  if (cupPlace) {
    const signal = worldPlace === undefined ? cupPlace.signal : worldPlace;
    const spot = signal && placeOf(signal);
    if (spot) {
      const name = contents?.signal === "cup_empty" ? "빈 컵" : contents?.signal === "cup_contains_drink" ? "음료가 든 컵" : "컵";
      const label = signal === "cup_missing_on_return" ? "식탁에 컵 없음"
        : (signal === "cup_in_sink" ? "싱크대 · " : "식탁 · ")+name;
      entities.push({id:"cup",label,spot});
    } else if (worldPlace === undefined) {
      const prior = lastWhere(observations,o => o.target === cupPlace.target && (o.signal === "cup_on_table" || o.signal === "cup_in_sink"));
      if (prior) {
        const fromSink = prior.signal === "cup_in_sink";
        const where = fromSink ? "싱크대" : "식탁";
        const carrying = cupPlace.signal === "cup_carried" || cupPlace.signal === "cup_carried_by_resident";
        const label = carrying ? "컵 이동 중 · "+where+"에서 출발" : "컵 사용 중 · 마지막 위치 "+where;
        entities.push({id:"cup-last-place",label,spot:{object:fromSink ? "sink" : "table"}});
      }
    }
  }
  if (spatial?.person.visible && spatial.person.position && spatial.person.room_label) {
    const {room_label,position} = spatial.person;
    entities.push({id:"detection",label:"사람 · "+room_label,spot:{position}});
  }
  for (const object of spatial?.objects ?? []) {
    if (object.status === "gone" || (worldPlace && object.id === cupPlace?.target)) continue;
    const spot: RecordedSpot | undefined = object.position ? {position:[object.position[0],object.position[2]],height:object.position[1]} : object.surface ? {object:object.surface} : undefined;
    if (spot) entities.push({id:`object-${object.id}`,label:OBJECT_NAME[object.cls]+(object.status === "out_of_view" ? " · 마지막 위치" : object.surface_label ? " · "+object.surface_label : ""),spot});
  }
  if (cameraRow?.camera_source === "localized" && camera) {
    entities.push({id:"robot",label:robot?.robot_state ? "로봇 · "+WORDS.system.robot[robot.robot_state] : "로봇",
      spot:{position:camera.position,height:camera.height_m}});
  }
  const activity = lastWhere(observations, o => o.signal !== "timeout");
  const focus: RecordedLocation[] = [];
  if ((activity && (activity === seat || activity === power)) ||
      (device && (!activity || (device.observed_ms ?? device.received_ms) > activity.atMs))) {
    focus.push({id:"seat",spot:{zone:"sofa_watch"}});
    if (televisionId) focus.push({id:"tv",spot:{object:televisionId}});
  } else {
    const cup = entities.find(e => e.id === "cup" || e.id === "cup-last-place");
    if (cup) focus.push(cup);
  }
  if (!focus.length) {
    const person = lastWhere(matched, e => !!e.spatial?.person.visible && !!e.spatial.person.position && !!e.spatial.person.room_label)?.spatial?.person;
    if (person?.position) focus.push({id:"detection",spot:{position:person.position}});
  }
  return {entities,camera,power:tv,focus,source:ref ?? (latest?.evidence.medium === "video" ? refOf(latest.evidence.ref) : undefined)};
}

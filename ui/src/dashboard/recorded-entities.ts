import type { ManualObservation, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { OBJECT_NAME } from "../../../src/world/labels";
import { lastWhere } from "./manual-timeline";
import { WORDS } from "./words";

const W = WORDS.manual;
export type RecordedSpot = { object: string } | { zone: "dining_seat" | "sofa_watch" } | { position: [number,number]; height?: number };
export type RecordedEntity = { id: string; label: string; spot?: RecordedSpot; detail?: string };
export interface FilmClock { url: string; seconds: number }

const refOf = (ref: string) => ref.replace(/^sha256:/, "");
const actorLabel = W.actors;
function placeOf(signal: ManualObservation["signal"]): RecordedSpot | undefined {
  switch (signal) {
    case "watching": case "viewer_present": case "viewer_left": case "viewing_area_empty": return {zone:"sofa_watch"};
    case "cup_in_sink": return {object:"sink"};
    case "cup_on_table": case "cup_missing_on_return": return {object:"table"};
    default: return undefined;
  }
}

export function recordedEntities(snapshot: Pick<ManualSnapshot,"session"|"entries"|"seq">, events: readonly StoredNodeDelivery[],
  film: FilmClock | null | undefined, frameEvents: readonly StoredNodeDelivery[] = events, television?: string | null) {
  const ref = film?.url.match(/\/([a-f0-9]{64})\.mp4$/)?.[1];
  const latest = lastWhere(snapshot.entries, e => e.seq <= snapshot.seq && !!e.observation)?.observation;
  const observations: ManualObservation[] = [];
  let earlierThan = Infinity;
  for (let i = snapshot.entries.length - 1; i >= 0; i--) {
    const entry = snapshot.entries[i]!;
    if (entry.seq > snapshot.seq) continue;
    const o = entry.observation;
    if (!o) continue;
    if (o.scene !== latest?.scene || (ref && (refOf(o.evidence.ref) !== ref || o.evidence.offsetMs > earlierThan))) break;
    if (ref) earlierThan = o.evidence.offsetMs;
    if (!film || o.evidence.offsetMs <= Math.round(film.seconds * 1000)) observations.push(o);
  }
  observations.reverse();
  const sceneStart = observations[0]?.atMs;
  const timeline = events.filter(e => e.session === snapshot.session && e.seq <= snapshot.seq);
  const matched = film ? frameEvents.filter(e => e.session === snapshot.session && !!e.recording && refOf(e.recording.ref) === ref &&
    e.recording.offsetMs <= Math.round(film.seconds*1000)).sort((a,b) => a.recording!.offsetMs-b.recording!.offsetMs)
    : timeline.filter(e => (!e.recording || refOf(e.recording.ref) === refOf(latest?.evidence.ref ?? "")) &&
      (sceneStart === undefined || (e.observed_ms ?? e.received_ms) >= sceneStart));
  const cameraRow = lastWhere(matched, e => e.camera !== undefined);
  const camera = cameraRow?.camera ?? null;
  const spatial = lastWhere(matched, e => !!e.spatial)?.spatial;
  const robot = lastWhere(timeline,e => e.robot_state !== undefined);
  const seat = lastWhere(observations, o => ["watching","viewer_left","viewing_area_empty","viewer_present"].includes(o.signal));
  const power = lastWhere(observations, o => o.signal === "tv_on" || o.signal === "tv_off");
  const cupPlace = lastWhere(observations, o => ["cup_on_table","cup_in_sink","cup_carried","cup_carried_by_resident","cup_missing_on_return","drinking","cup_reused"].includes(o.signal));
  const contents = lastWhere(observations,o => o.target === cupPlace?.target && ["cup_empty","cup_contents_unknown","cup_contains_drink"].includes(o.signal));
  const resident = lastWhere(observations, o => o.actor === "resident");
  const performer = lastWhere(observations, o => o.actor === "performer");
  const entities: RecordedEntity[] = [];
  const televisionId = power?.target ?? seat?.target ?? television;
  const device = lastWhere(timeline,e => e.topic === "/device/changes" && !!e.power && e.device_id === televisionId && !!televisionId &&
    (!power || (e.device_id === power.target && (e.observed_ms ?? e.received_ms) > power.atMs)) &&
    (!film || (sceneStart !== undefined && (e.observed_ms ?? e.received_ms) >= sceneStart)));
  const tv = device?.device_id && device.power ? {id:device.device_id,value:device.power,source:W.stage[device.status as keyof typeof W.stage] ?? W.source.device}
    : power ? {id:power.target,value:power.signal === "tv_on" ? "on" as const : "off" as const,source:W.source[power.evidence.medium]+
      (power.actor === "resident" || power.actor === "performer" ? " · "+actorLabel[power.actor] : "")} : null;
  if (tv) {
    entities.push({id:"tv",label:"TV · "+W.power[tv.value],spot:{object:tv.id}, detail:tv.source});
  } else if (televisionId) {
    entities.push({id:"tv",label:"TV · 전원 미확인",spot:{object:televisionId}});
  }
  if (seat) {
    const occupied = seat.signal === "watching" || seat.signal === "viewer_present";
    const state = occupied ? "시청 중" : seat.signal === "viewer_left" ? "사용자 이탈" : "비어 있음";
    entities.push({id:"seat",label:"시청 자리 · "+state,spot:placeOf(seat.signal)});
  }
  if (resident) {
    const vacated = seat && (seat.signal === "viewer_left" || seat.signal === "viewing_area_empty");
    const departed = resident.signal === "viewer_left" || resident.signal === "cup_left";
    const viewing = resident.signal === "watching" || resident.signal === "viewer_present";
    const spot = departed || (viewing && vacated) ? undefined : placeOf(resident.signal);
    entities.push({id:"resident",label:"사용자 · "+W.signals[resident.signal],spot,detail:departed ? "이후 위치 미확인" : undefined});
  }
  if (cupPlace) {
    const places: Partial<Record<ManualObservation["signal"],string>> = {
      cup_in_sink:"싱크대", cup_on_table:"식탁", cup_carried:actorLabel[cupPlace.actor]+" 운반 중", cup_carried_by_resident:"사용자 운반 중", cup_missing_on_return:"식탁에 없음",
      drinking:"사용 중", cup_reused:"재사용 중",
    };
    entities.push({id:"cup",label:"컵 · "+places[cupPlace.signal],spot:placeOf(cupPlace.signal),
      detail:contents ? W.signals[contents.signal] : undefined});
    if (cupPlace.signal === "cup_carried" || cupPlace.signal === "cup_carried_by_resident") {
      const prior = lastWhere(observations,o => o.target === cupPlace.target && (o.signal === "cup_on_table" || o.signal === "cup_in_sink"));
      if (prior) entities.push({id:"cup-last-place",label:"컵 마지막 확인 위치 · "+places[prior.signal],spot:placeOf(prior.signal)});
    }
  }
  if (performer) entities.push({id:"performer",label:"시연자 · "+W.signals[performer.signal],spot:placeOf(performer.signal),detail:"마지막 관찰"});
  if (spatial?.person.visible) {
    const p = spatial.person;
    entities.push({id:"detection",label:"사람 감지 · "+(p.room_label ?? "위치 미확인"),
      spot:p.position && p.room_label ? {position:p.position} : undefined});
  }
  for (const object of spatial?.objects ?? []) {
    if (object.status === "gone") continue;
    const spot: RecordedSpot | undefined = object.position ? {position:[object.position[0],object.position[2]],height:object.position[1]} : object.surface ? {object:object.surface} : undefined;
    entities.push({id:"object-"+object.id,label:OBJECT_NAME[object.cls]+" · "+(object.status === "out_of_view" ? "마지막 위치" : object.surface_label ?? "관찰됨"),spot});
  }
  const robotEye = cameraRow?.camera_source === "localized" && camera ? {position:camera.position,height:camera.height_m} : undefined;
  const robotLocation = robotEye ? "폰으로 확인한 로봇 시점" : "위치 미측정";
  entities.push({id:"robot",label:"로봇 · "+(robot?.robot_state ? WORDS.system.robot[robot.robot_state] : "상태 미확인"),
    spot:robotEye,detail:robot?.step?.label ? robot.step.label+" · "+robotLocation : robotLocation});
  entities.push({id:"camera",label:camera ? (cameraRow?.camera_source === "video" ? "폰 · 재생 설정 위치" : cameraRow?.camera_source === "estimated" ? "폰 · 추정 위치" : "폰 · 기록 위치") : "폰 위치 미확인",
    spot:camera ? {position:camera.position,height:camera.height_m} : undefined});
  const tvId = tv?.id ?? seat?.target;
  const commands = timeline.filter(e => e.topic === "/device/command" && e.to === "devices"
    && (!tvId || e.device_id === tvId) && (!film || (sceneStart !== undefined && e.received_ms >= sceneStart)));
  const command = commands.at(-1);
  const result = command?.command_id ? lastWhere(timeline,e => e.topic === "/device/result" && e.command_id === command.command_id && e.device_id === command.device_id) : undefined;
  entities.push({id:"command",label:command ? command.message+" · 기기 노드 수신" : "기기 명령 수신 0건",spot:command?.device_id ? {object:command.device_id} : undefined,
    detail:result?.status ? W.stage[result.status as keyof typeof W.stage] ?? result.status : undefined});
  return {entities,camera,power:tv};
}

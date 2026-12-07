import type { ServerMessage } from "../../../src/contract/events";
import type { XZ } from "../../../src/contract/plan";
import type { SceneRelation } from "../../../src/contract/observe";
import type { Zone } from "../../../src/contract/stations";
import { insidePolygon } from "../../../src/layout/browser";
import { FACT_FRESH_MS, FRESH_MS } from "../../../src/world/vocab";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { HomeIndex } from "./home";
import { lastWhere } from "./manual-timeline";

function uniqueFurniture(home: HomeIndex, type: string) {
  const matches = [...home.objects].filter(([,object]) => object.type === type);
  return matches.length === 1 ? matches[0]![0] : null;
}

export type ResidentFrame = {
  scene?: { at: number; relations: readonly SceneRelation[] };
  previousRelations?: readonly SceneRelation[];
  spatial?: { at: number; visible: boolean; position: XZ | null; positionAt: number | null; room: string | null; count?: number };
  saidRoom?: { at_ms: number; room: string };
};

const landmarks = {
  couch: ["sofa","소파"], sofa: ["sofa","소파"], chair: ["dining_chair","식탁 의자"],
  refrigerator: ["fridge","냉장고"], dining_table: ["dining_table","식탁"], coffee_table: ["coffee_table","거실 탁자"],
  tv_stand: ["tv_stand","TV 받침대"], counter: ["counter","조리대"],
} as const;

function residentLandmark(relations: readonly SceneRelation[], room: string | undefined, home: HomeIndex, zones: readonly Zone[]) {
  const poses = relations.filter(r => /^person(?:_\d+)?$/.test(r.subject) && (r.relation === "sitting_on" || r.relation === "standing_at"));
  if (!poses.length || new Set(poses.map(p => p.relation)).size !== 1) return null;
  const pose = poses.find(p => p.object === "chair") ?? poses[0]!;
  if (poses.some(p => p.object !== pose.object && !(pose.object === "chair" && p.object === "dining_table"))) return null;
  const key = pose.object.replace(/_\d+$/, "");
  if (!Object.hasOwn(landmarks, key)) return null;
  const [type, name] = landmarks[key as keyof typeof landmarks];
  const posture = pose.relation === "sitting_on" ? "seated" as const : "standing" as const;
  if (posture === "seated" && type !== "dining_chair" && type !== "sofa") return null;
  const candidates = [...home.objects].filter(([,o]) => o.type === type && (!room || o.room === room));
  const zoneId = type === "fridge" ? "fridge_front" : type === "dining_chair" || type === "dining_table" ? "dining_seat" : null;
  const zone = zones.find(z => z.id === zoneId && z.room === room && z.polygon.length >= 3);
  const center: XZ | null = zone ? zone.polygon.reduce<XZ>((sum,p) => [sum[0]+p[0]/zone.polygon.length, sum[1]+p[1]/zone.polygon.length],[0,0]) : null;
  let id = candidates.length === 1 ? candidates[0]![0] : null;
  if (type === "dining_chair" && zone && center && relations.some(r => r.object === "dining_table" || r.subject === "dining_table")) {
    // A representative seat in the registered dining zone, even when several seats fit the observation.
    const distance = (p: XZ) => Math.hypot(p[0]-center[0], p[1]-center[1]);
    id = candidates.filter(([,o]) => insidePolygon(o.position,zone.polygon))
      .sort((a,b) => distance(a[1].position)-distance(b[1].position) || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  }
  if (!id) return null;
  return {id, posture, label: name, floor: posture === "standing" && type === "fridge" ? center : null};
}

function residentEvidence(frame: ResidentFrame, home: HomeIndex, zones: readonly Zone[], now: number) {
  const {scene, spatial} = frame;
  const fresh = (at: number | null | undefined, span: number) => at != null && at <= now && now - at < span;
  const current = scene && fresh(scene.at,FACT_FRESH_MS) ? scene : null;
  const sample = spatial && fresh(spatial.at,FRESH_MS) ? spatial : null;
  const own = current?.relations.filter(r => /^person(?:_\d+)?$/.test(r.subject)) ?? [];
  const absent = spatial && spatial.at <= now && (!spatial.visible || (spatial.count ?? 1) > 1) && spatial.at >= (current?.at ?? -Infinity);
  const seen = own.length > 0 && new Set(own.map(r => r.subject)).size === 1 && !own.some(r => r.relation === "not_visible");
  const position = sample?.visible && (sample.count ?? 1) === 1 && sample.position?.every(Number.isFinite) && fresh(sample.positionAt,FRESH_MS) &&
    (seen || !current || sample.positionAt! >= current.at) ? sample.position : null;
  const places = new Set(own.map(r => r.place).filter(p => p !== "unknown"));
  const reported = places.size === 1 ? [...places][0] : null;
  const room = (value: string | null | undefined) => home.rooms.find(r => r.id === (value === "living_room" ? "living" : value) || r.label === value);
  const sceneRoom = seen && !absent ? room(reported) : null;
  const measuredRoom = position ? room(sample?.room ?? home.roomAt(position)) : null;
  const anchoredRoom = sceneRoom ?? measuredRoom;
  const canUseLandmark = seen && !absent && places.size <= 1 && (!reported || sceneRoom) &&
    (!sceneRoom || !measuredRoom || sceneRoom.id === measuredRoom.id);
  const resident = canUseLandmark ? residentLandmark(current!.relations,anchoredRoom?.id,home,zones) : null;
  const said = frame.saidRoom;
  const worldRoom = said && sample?.visible && sample.count === 1 && fresh(said.at_ms,FACT_FRESH_MS) &&
    (!current || said.at_ms >= current.at && seen) ? room(said.room) : null;
  const observedRoom = measuredRoom ?? sceneRoom ?? worldRoom ?? (resident ? room(home.objects.get(resident.id)?.room) : null);
  return {person: absent ? null : position, resident, residentRoom: observedRoom?.id ?? null, residentRoomLabel: observedRoom?.label ?? null};
}

export function liveResidentMessage(previous: ResidentFrame, message: ServerMessage): ResidentFrame {
  if (message.type === "hello") return {};
  if (message.type === "brain" && !message.replay && message.event.type === "observe") {
    const e = message.event;
    if (!e.closer && e.scene?.relations && e.captured_at_ms >= (previous.scene?.at ?? -Infinity)) {
      return {...previous,previousRelations:e.captured_at_ms === previous.scene?.at ? previous.previousRelations : previous.scene?.relations,
        scene:{at:e.captured_at_ms,relations:e.scene.relations}};
    }
  }
  if (message.type === "world") {
    const {person, frame_ms: at} = message.world;
    if (at === null) return previous.spatial ? {} : previous;
    if (at >= (previous.spatial?.at ?? -Infinity)) {
      return {...previous,saidRoom:message.world.person_said_room,
        spatial:{at,visible:person.visible,position:person.position,positionAt:person.position_ms,room:person.room,count:person.count}};
    }
  }
  return previous;
}

export function liveResidentEvidence(input: ResidentFrame, home: HomeIndex, zones: readonly Zone[], now: number) {
  const expiry = [input.scene && input.scene.at + FACT_FRESH_MS, input.saidRoom && input.saidRoom.at_ms + FACT_FRESH_MS, input.spatial && input.spatial.at + FRESH_MS,
    input.spatial?.positionAt != null ? input.spatial.positionAt + FRESH_MS : undefined];
  const expires = expiry.filter((t): t is number => t !== undefined && t > now);
  return {...residentEvidence(input,home,zones,now),expiresAt:expires.length ? Math.min(...expires) : null};
}

/** Only the current clip's observations can place an object in the native scene. */
export function recordedTwinEvidence(rows: readonly StoredNodeDelivery[], sha: string, ms: number,
  home: HomeIndex, zones: readonly Zone[] = []) {
  const matches = (frame?: {ref: string; offsetMs: number} | null) =>
    !!frame && frame.ref.replace(/^sha256:/, "") === sha && frame.offsetMs <= ms;
  const scene = lastWhere(rows, r => r.topic === "/perception/scene" && !!r.relations && matches(r.recording));
  const world = lastWhere(rows, r => r.topic === "/world/state" && !!r.spatial && matches(r.recording));
  const sceneMs = scene?.recording?.offsetMs ?? -1;
  const newer = world?.spatial?.objects.find(o => o.cls === "cup" && (o.status === "gone"
    ? matches(o.gone) && o.gone!.offsetMs > sceneMs
    : matches(o.place) && o.place!.offsetMs > sceneMs));
  const relations = scene?.relations ?? [];
  const frame: ResidentFrame = {};
  for (const row of rows) {
    if ((!row.relations && !row.spatial) || !row.recording || !matches(row.recording)) continue;
    const at = row.recording.offsetMs;
    if (row.topic === "/perception/scene" && row.scene_kind !== "closer_scene" && row.relations && at >= (frame.scene?.at ?? -Infinity)) {
      frame.scene = {at,relations:row.relations};
    }
    if (row.topic === "/world/state" && row.spatial && at >= (frame.spatial?.at ?? -Infinity)) {
      const {visible,position,room_label} = row.spatial.person;
      frame.spatial = {at,visible,position,positionAt:at,room:room_label};
    }
  }
  const personEvidence = residentEvidence(frame,home,zones,ms);
  const holdsCup = relations.filter(r => r.relation === "holding" && /^cup(?:_\d+)?$/.test(r.object));
  if (holdsCup.length && (!newer || (newer.status === "present" && newer.place?.value === "in_hand"))) {
    return {cup:null, ...personEvidence, grip:holdsCup.every(r => r.subject === "camera_holder")};
  }
  const placed = newer ? [] : relations.filter(r => /^cup(?:_\d+)?$/.test(r.subject));
  if (placed.some(r => (r.relation === "inside" || r.relation === "placed_on") && /^sink(?:_\d+)?$/.test(r.object))) {
    const sink = uniqueFurniture(home, "sink_counter");
    return {cup:sink ? {id:sink,surface:"basin" as const} : null, ...personEvidence, grip:false};
  }
  const observed = world?.spatial?.objects.find(o => o.cls === "cup" && o.status === "present" && o.place?.value === "on_table" &&
    matches(o.place) && o.place.offsetMs === world.recording?.offsetMs && o.place.offsetMs >= (scene?.recording?.offsetMs ?? 0));
  const table = observed?.surface && home.objects.get(observed.surface)?.type === "dining_table" ? observed.surface :
    placed.some(r => r.relation === "placed_on" && /^dining_table(?:_\d+)?$/.test(r.object)) ? uniqueFurniture(home, "dining_table") : null;
  return {cup:table ? {id:table,surface:"top" as const} : null, ...personEvidence, grip:false};
}

/** The initial simulated state seeds the replay. Later changes require a received confirmation. */
export function recordedTvState(rows: readonly StoredNodeDelivery[], device: string | null, start: number | undefined, ms: number) {
  if (!device || start === undefined) return null;
  const event = lastWhere(rows, r => r.topic === "/device/changes" && r.device_id === device && !!r.power &&
    r.received_ms <= start + ms && (r.status === "confirmed" || (r.state_source === "twin" && r.status === "simulated" && r.received_ms <= start)));
  return event?.power ? {id:device, value:event.power, initial:event.status === "simulated"} : null;
}

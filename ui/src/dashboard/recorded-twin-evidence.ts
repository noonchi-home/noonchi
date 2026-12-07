import type { ServerMessage } from "../../../src/contract/events";
import type { XZ } from "../../../src/contract/plan";
import type { SceneRelation } from "../../../src/contract/observe";
import type { Zone } from "../../../src/contract/stations";
import { insidePolygon } from "../../../src/layout/browser";
import { FACT_FRESH_MS, FRESH_MS } from "../../../src/world/vocab";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { HomeIndex } from "./home";
import { lastWhere } from "./manual-timeline";
import { updateSceneChanges, type SceneChangeHistory } from "./scene-graph";
import { updateLiveTwinPower, type LiveTwinPower } from "./twin-signals";
import { updateScreenSight, type ScreenSight } from "./twin-tv-screen";
import { cupEvidence, mergeCups, sceneCups, worldCup, type CupSample, type CupSamples } from "./twin-cup-evidence";

type ResidentScene = {at: number; relations: readonly SceneRelation[]};
export type ResidentFrame = {
  scene?: ResidentScene;
  previousScene?: ResidentScene;
  graph?: SceneChangeHistory;
  televisionPower?: LiveTwinPower;
  televisionSight?: ScreenSight;
  spatial?: { at: number; visible: boolean; position: XZ | null; positionAt: number | null; room: string | null;
    count?: number; visibleSince?: number | null };
  saidRoom?: { at_ms: number; room: string };
  cups?: CupSamples;
};

const landmarks = {
  couch: ["sofa","소파"], sofa: ["sofa","소파"], chair: ["dining_chair","식탁 의자"],
  refrigerator: ["fridge","냉장고"], dining_table: ["dining_table","식탁"], coffee_table: ["coffee_table","거실 탁자"],
  tv_stand: ["tv_stand","TV 받침대"], counter: ["counter","조리대"],
} as const;

function zoneCenter(zone: Zone): XZ {
  return zone.polygon.reduce<XZ>((sum,p) => [sum[0]+p[0]/zone.polygon.length,sum[1]+p[1]/zone.polygon.length],[0,0]);
}

function diningStandingFloor(home: HomeIndex, zones: readonly Zone[], table: string): XZ | null {
  const object = home.objects.get(table);
  const zone = zones.find(z => z.id === "dining_seat" && z.room === home.roomOf(table) && z.polygon.length >= 3);
  if (!zone || !object) return null;
  const center = zoneCenter(zone);
  const candidates: XZ[] = [center,...zone.polygon.map(([x,z]): XZ => [center[0]+(x-center[0])*.65,center[1]+(z-center[1])*.65])];
  const distance = (a: XZ, b: XZ) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  const nearby = candidates.filter(p => insidePolygon(p,zone.polygon) && distance(p,object.position) >= .5 && distance(p,object.position) <= 1.6);
  const chairs = [...home.objects.values()].filter(o => o.type === "dining_chair" && o.room === zone.room);
  return nearby.find(p => chairs.every(chair => distance(p,chair.position) >= .33)) ?? nearby[0] ?? null;
}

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
  const center = zone ? zoneCenter(zone) : null;
  let id = candidates.length === 1 ? candidates[0]![0] : null;
  if (type === "dining_chair" && zone && center && relations.some(r => r.object === "dining_table" || r.subject === "dining_table")) {
    // A representative seat in the registered dining zone, even when several seats fit the observation.
    const distance = (p: XZ) => Math.hypot(p[0]-center[0], p[1]-center[1]);
    id = candidates.filter(([,o]) => insidePolygon(o.position,zone.polygon))
      .sort((a,b) => distance(a[1].position)-distance(b[1].position) || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  }
  if (!id) return null;
  return {id,posture,label:name,floor:posture !== "standing" ? null : type === "fridge" ? center
    : type === "dining_table" ? diningStandingFloor(home,zones,id) : null,faceSupport:type === "dining_table",
    seatKind:type === "sofa" || type === "dining_chair" ? type : undefined};
}

export type ActivityTarget = {id: string; withResident: boolean};
const isPerson = (name: string) => /^person(?:_\d+)?$/.test(name);
const isCup = (name: string) => /^cup(?:_\d+)?$/.test(name);
const furnitureKind = (name: string) => name.replace(/_\d+$/, "");

function observedActivity(frame: ResidentFrame, home: HomeIndex, zones: readonly Zone[], now: number,
  person: XZ | null, cups: ReturnType<typeof cupEvidence>["cups"], inspectedAt?: number): ActivityTarget | null {
  const scene = frame.scene;
  const relations = scene && scene.at <= now && now - scene.at < FACT_FRESH_MS ? scene.relations : [];
  const furniture = (type: string, withResident: boolean) => {
    const candidates = [...home.objects].filter(([,object]) => object.type === type);
    return candidates.length === 1 && candidates[0] ? {id:candidates[0][0],withResident} : null;
  };
  const nearTable = relations.some(r => furnitureKind(r.subject) === "dining_table" || furnitureKind(r.object) === "dining_table");
  const poseTarget = (r: SceneRelation) => {
    if (r.relation !== "sitting_on" && r.relation !== "standing_at") return null;
    const kind = furnitureKind(r.object);
    if (kind === "dining_table" || (kind === "chair" && nearTable)) return "dining_table";
    if (kind === "couch" || kind === "sofa") return "sofa";
    return kind === "sink" || kind === "sink_counter" ? "sink_counter" : null;
  };
  const people = relations.filter(r => isPerson(r.subject));
  const checkedPerson = new Set(people.map(r => r.subject)).size === 1 && !people.some(r => r.relation === "not_visible");
  const personTargets = new Set(people.map(poseTarget).filter(kind => kind !== null));
  const [personTarget] = personTargets;
  if (checkedPerson && personTarget && personTargets.size === 1) return furniture(personTarget,true);

  const held = relations.some(r => r.subject === "camera_holder" && r.relation === "holding" && isCup(r.object));
  const holder = relations.find(r => r.subject === "camera_holder" && poseTarget(r));
  const holderTarget = holder && poseTarget(holder);
  if (held && holderTarget) return furniture(holderTarget,false);
  if (person && zones.some(zone => zone.id === "dining_seat" && zone.room === home.roomAt(person) && insidePolygon(person,zone.polygon))) {
    return furniture("dining_table",true);
  }
  const sink = cups.find(c => c.support === "sink_counter");
  if (sink && relations.some(r => isCup(r.subject) && (r.relation === "inside" || r.relation === "placed_on") &&
      /^(sink|sink_counter)$/.test(furnitureKind(r.object)))) return {id:sink.id,withResident:false};
  const tableCup = cups.find(c => c.support === "dining_table" && (now - c.placedAt < FRESH_MS ||
    (inspectedAt !== undefined && now - inspectedAt < FRESH_MS)));
  return tableCup ? {id:tableCup.id,withResident:false} : null;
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
  if (message.type === "state") {
    const televisionPower = updateLiveTwinPower(previous.televisionPower,message.state);
    return televisionPower !== previous.televisionPower ? {...previous,televisionPower} : previous;
  }
  if (message.type === "brain" && !message.replay && message.event.type === "observe") {
    const e = message.event;
    const relations = e.scene?.relations;
    if (relations) {
      const at = e.captured_at_ms;
      const televisionSight = updateScreenSight(previous.televisionSight,relations,at);
      const cups = mergeCups(previous.cups,sceneCups(relations,at,at,!!e.closer));
      const kind = e.closer ? "closer" : "scene";
      const source = updateSceneChanges(previous.graph?.[kind], at, relations);
      const graph = {...previous.graph, [kind]:source};
      if (!e.closer && at >= (previous.scene?.at ?? -Infinity)) {
        return {...previous,cups,graph,televisionSight,previousScene:at === previous.scene?.at ? previous.previousScene : previous.scene,
          scene:{at,relations}};
      }
      if (source !== previous.graph?.[kind] || cups !== previous.cups || televisionSight !== previous.televisionSight)
        return {...previous,cups,graph,televisionSight};
    }
  }
  if (message.type === "world") {
    const {person, frame_ms: at} = message.world;
    if (at === null) return previous.spatial ? {televisionPower:previous.televisionPower} : previous;
    if (at >= (previous.spatial?.at ?? -Infinity)) {
      const samples: CupSample[] = [];
      for (const object of message.world.objects ?? []) {
        if (object.cls !== "cup") continue;
        const {facts, gone_at_ms:goneAt} = object;
        if (object.status === "gone") {
          if (goneAt != null) samples.push({kind:"elsewhere",subject:object.id,at:goneAt,capturedAt:goneAt});
        } else if (facts.place?.certainty === "confirmed") {
          const {value,at_ms:capturedAt} = facts.place;
          samples.push(worldCup(object.id,object.surface,value,capturedAt,capturedAt));
        }
      }
      return {...previous,cups:mergeCups(previous.cups,samples),saidRoom:message.world.person_said_room,
        spatial:{at,visible:person.visible,position:person.position,positionAt:person.position_ms,room:person.room,
          count:person.count,visibleSince:person.since_ms}};
    }
  }
  return previous;
}

function twinEvidenceAt(input: ResidentFrame, home: HomeIndex, zones: readonly Zone[], now: number, recording = false, inspectedAt?: number) {
  const resident = residentEvidence(input,home,zones,now);
  const cups = cupEvidence(input.cups,home,now,recording);
  return {...resident,...cups,activity:observedActivity(input,home,zones,now,resident.person,cups.cups,inspectedAt)};
}

const LIVE_POSE_GAP_MS = 1250;

export function liveResidentEvidence(input: ResidentFrame, home: HomeIndex, zones: readonly Zone[], now: number) {
  const evidence = twinEvidenceAt(input,home,zones,now);
  const {scene,previousScene,spatial} = input;
  const canHold = scene && previousScene && spatial?.visible && spatial.count === 1 &&
    spatial.at <= now && (spatial.visibleSince ?? -Infinity) <= previousScene.at &&
    scene.at <= now && !scene.relations.some(r => isPerson(r.subject));
  const holdUntil = canHold ? Math.min(scene.at + LIVE_POSE_GAP_MS,previousScene.at + FACT_FRESH_MS,spatial.at + FRESH_MS) : 0;
  const last = canHold && now < holdUntil ? residentEvidence({...input,scene:previousScene},home,zones,now) : null;
  const held = last?.resident && (!spatial?.room || spatial.room === last.residentRoom) ? last : null;
  const expiry = [held ? holdUntil : undefined,input.scene && input.scene.at + FACT_FRESH_MS, input.saidRoom && input.saidRoom.at_ms + FACT_FRESH_MS, input.spatial && input.spatial.at + FRESH_MS,
    input.spatial?.positionAt != null ? input.spatial.positionAt + FRESH_MS : undefined,
    ...[...input.cups?.values() ?? []].flatMap(cup => [cup.at + FACT_FRESH_MS,
      cup.kind === "placed" ? (cup.placedAt ?? cup.at) + FRESH_MS : undefined])];
  const expires = expiry.filter((t): t is number => t !== undefined && t > now);
  return {...evidence,...held,residentLastSeen:!!held,expiresAt:expires.length ? Math.min(...expires) : null};
}

/** Only the current clip's observations can place an object in the native scene. */
export function recordedTwinEvidence(rows: readonly StoredNodeDelivery[], sha: string, ms: number,
  home: HomeIndex, zones: readonly Zone[] = []) {
  const matches = (frame?: {ref: string; offsetMs: number} | null) =>
    !!frame && frame.ref.replace(/^sha256:/, "") === sha && frame.offsetMs <= ms;
  const frame: ResidentFrame = {};
  let inspectedAt: number | undefined;
  for (const row of rows) {
    if ((!row.relations && !row.spatial && row.topic !== "/userfsm/happened") || !row.recording || !matches(row.recording)) continue;
    const at = row.recording.offsetMs;
    if (row.topic === "/userfsm/happened" && row.userfsm?.trigger === "cup became empty" && at > (inspectedAt ?? -Infinity)) inspectedAt = at;
    if (row.topic === "/perception/scene" && row.relations) {
      const closer = row.scene_kind === "closer_scene";
      frame.cups = mergeCups(frame.cups,sceneCups(row.relations,at,row.observed_ms ?? null,closer));
      if (!closer && at >= (frame.scene?.at ?? -Infinity)) frame.scene = {at,relations:row.relations};
    }
    if (row.topic === "/world/state" && row.spatial) {
      const {visible,position,room_label} = row.spatial.person;
      if (at >= (frame.spatial?.at ?? -Infinity)) frame.spatial = {at,visible,position,positionAt:at,room:room_label};
      const samples: CupSample[] = [];
      for (const object of row.spatial.objects) {
        if (object.cls !== "cup") continue;
        const {place,gone} = object;
        if (object.status === "gone") {
          if (gone && matches(gone)) samples.push({kind:"elsewhere",subject:object.id,at:gone.offsetMs,capturedAt:gone.at_ms});
        } else if (place && matches(place)) {
          samples.push(worldCup(object.id,object.surface,place.value,place.offsetMs,place.at_ms));
        }
      }
      frame.cups = mergeCups(frame.cups,samples);
    }
  }
  return twinEvidenceAt(frame,home,zones,ms,true,inspectedAt);
}

/** The initial simulated state seeds the replay. Later changes require a received confirmation. */
export function recordedTvState(rows: readonly StoredNodeDelivery[], device: string | null, start: number | undefined, ms: number) {
  if (!device || start === undefined) return null;
  const event = lastWhere(rows, r => r.topic === "/device/changes" && r.device_id === device && !!r.power &&
    r.received_ms <= start + ms && (r.status === "confirmed" || (r.state_source === "twin" && r.status === "simulated" && r.received_ms <= start)));
  return event?.power ? {id:device, value:event.power, initial:event.status === "simulated"} : null;
}

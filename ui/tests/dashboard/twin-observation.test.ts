import { describe, expect, it } from "vitest";
import { STEP_LABEL } from "../../../src/act/labels";
import type { DeviceState } from "../../../src/contract/devices";
import type { ServerMessage } from "../../../src/contract/events";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import type { WorldView } from "../../../src/contract/world";
import { liveResidentEvidence, liveResidentMessage, observeTwin, recordedTwinEvidence, type ResidentFrame } from "../../src/dashboard/recorded-twin-evidence";
import { deliveryObservations, liveObservations, type TwinObservation } from "../../src/dashboard/twin-observation";
import { liveTwinSignals, twinSignalText } from "../../src/dashboard/twin-signals";
import { liveTvScreen } from "../../src/dashboard/twin-tv-screen";
import { liveCloidMotion, recordedCloidMotion } from "../../src/twin/3d/cloid";
import { cupGripOf } from "../../src/twin/3d/cup-placement";
import { HOME, SCENE, SINK, TABLE } from "./cup-run";

const sha = "45".repeat(32);
const ref = "sha256:" + sha;
const zones = SCENE.stations.zones;
const seat = zones.find(zone => zone.id === "dining_seat")!;
const seated = seat.polygon.reduce<[number, number]>((sum, p) => [sum[0] + p[0] / seat.polygon.length, sum[1] + p[1] / seat.polygon.length], [0, 0]);
const living = HOME.rooms.find(room => room.id === HOME.roomAt(seated))!;
const television = [...HOME.objects].find(([, object]) => object.type === "tv")![0];

/** One thing that happened in the home, written once and handed to each input mode in its own format. */
type Happened =
  | { at: number; scene: SceneRelation[] }
  | { at: number; person: { visible: boolean; position: [number, number] | null }; cup?: { place: "on_table" | "in_sink"; surface: string; since: number } }
  | { at: number; emptied: true }
  | { at: number; robot: "run" | "idle"; step: string | null }
  | { at: number; tv: "on" | "off" }
  | { at: number; command: "off" };

const story: Happened[] = [
  { at: 1000, scene: [{ subject: "person", relation: "sitting_on", object: "chair", place: "living_room" },
    { subject: "cup_1", relation: "placed_on", object: "dining_table", place: "living_room" }] },
  { at: 1200, person: { visible: true, position: seated }, cup: { place: "on_table", surface: TABLE, since: 1000 } },
  { at: 1500, tv: "on" },
  { at: 2000, emptied: true },
  { at: 2400, command: "off" },
  { at: 2600, tv: "off" },
  { at: 3000, robot: "run", step: STEP_LABEL.pickCup },
  { at: 3500, scene: [{ subject: "camera_holder", relation: "holding", object: "cup_1", place: "living_room" },
    { subject: "camera_holder", relation: "standing_at", object: "dining_table", place: "living_room" }] },
  { at: 5200, robot: "run", step: STEP_LABEL.placeCup },
  { at: 6000, scene: [{ subject: "cup_1", relation: "inside", object: "sink", place: "kitchen" }] },
  { at: 6100, person: { visible: false, position: null }, cup: { place: "in_sink", surface: SINK, since: 6000 } },
  { at: 6500, robot: "idle", step: null },
];

/** The live dashboard's socket messages (/events). The socket carries no device command and no user FSM judgment. */
function socket(event: Happened): ServerMessage[] {
  if ("scene" in event) return [{ type: "brain", event: { type: "observe", at_ms: event.at + 40, captured_at_ms: event.at, frame_id: "f" + event.at,
    yolo: null, vlm: "ok", scene: { observations: [], relations: event.scene } } } as ServerMessage];
  if ("person" in event) return [{ type: "world", world: { at_ms: event.at, frame_ms: event.at,
    person: { visible: event.person.visible, count: event.person.visible ? 1 : 0, since_ms: event.person.visible ? 900 : event.at,
      position: event.person.position, position_ms: event.person.position ? event.at : null, last_seen_ms: event.at,
      room: event.person.position ? living.id : null, room_label: event.person.position ? living.label : null },
    objects: event.cup ? [{ id: "cup_1", cls: "cup", surface: event.cup.surface, status: "seen",
      facts: { place: { value: event.cup.place, certainty: "confirmed", at_ms: event.cup.since } } }] : [] } as unknown as WorldView }];
  if ("robot" in event) return [{ type: "robot", state: event.robot, since_ms: event.at,
    step: event.step ? { plan_id: "p", number: 1, label: event.step } : null }];
  if ("tv" in event) return [{ type: "state", state: { id: television, twin: { power: event.tv },
    readback: { source: "relay", deviceId: television, at: new Date(event.at).toISOString() } } as unknown as DeviceState }];
  return [];
}

/** The stored deliveries both dashboards poll (/api/manual-learning/bus). A film gives each camera row its place in the clip. */
function deliveries(event: Happened, film: boolean): StoredNodeDelivery[] {
  const base = { id: event.at, session: "s", seq: 0, event: "node_delivery" as const, message: "", issued_ms: event.at, received_ms: event.at + 30 };
  const source = (at: number) => film ? { ref, offsetMs: at } : null;
  const frame = (at: number) => film ? { ref, offsetMs: at, at_ms: at } : { ref: "live:boot", offsetMs: at, at_ms: at };
  if ("scene" in event) return [{ ...base, from: "perception", to: "world", topic: "/perception/scene", scene_kind: "scene", frame_id: "f" + event.at,
    observed_ms: event.at, recording: source(event.at), relations: event.scene }];
  if ("person" in event) return [{ ...base, from: "world", to: "brain", topic: "/world/state", observed_ms: event.at, recording: source(event.at),
    spatial: { person: { visible: event.person.visible, position: event.person.position, room_label: event.person.position ? living.label : null,
      count: event.person.visible ? 1 : 0, ...(event.person.visible && { since: frame(900) }) },
    objects: event.cup ? [{ id: "cup_1", cls: "cup", position: null, surface: event.cup.surface, surface_label: null, status: "seen",
      place: { value: event.cup.place, ...frame(event.cup.since) } }] as never : [] } }];
  if ("emptied" in event) return [{ ...base, from: "userfsm", to: "recorder", topic: "/userfsm/happened", observed_ms: event.at, recording: source(event.at),
    userfsm: { trigger: "cup became empty", happened: "", state: "" } as never }];
  if ("robot" in event) return [{ ...base, from: "act", to: "recorder", topic: "/robot/changes", robot_state: event.robot,
    step: event.step ? { plan_id: "p", number: 1, label: event.step } : null }];
  if ("tv" in event) return [{ ...base, from: "devices", to: "world", topic: "/device/changes", device_id: television, observed_ms: event.at,
    power: event.tv, state_source: "relay", status: "confirmed" }];
  return [{ ...base, from: "act", to: "devices", topic: "/device/command", device_id: television, command_id: "c" + event.at,
    status: "requested", message: "TV 끄기 요청" }];
}

const until = (now: number) => story.filter(event => event.at <= now);
const shown = <T extends { cups: readonly { id: string; subject: string; support: string; surface: string }[] }>(evidence: T) => {
  const { cups, person, resident, residentRoom, activity, grip, gripSubject } = evidence as T & Record<string, unknown>;
  return { cups: cups.map(({ id, subject, support, surface }) => ({ id, subject, support, surface })), person, resident, residentRoom, activity, grip, gripSubject };
};

/** The live dashboard: socket messages as they arrive, plus what only the delivery bus carries. */
function liveFrame(now: number): ResidentFrame {
  const socketFrame = until(now).flatMap(socket).reduce(liveResidentMessage, {} as ResidentFrame);
  return until(now).flatMap(event => deliveries(event, false)).flatMap(row => deliveryObservations(row, { kind: "live" }))
    .filter(seen => seen.kind === "command" || seen.kind === "inspected").reduce(observeTwin, socketFrame);
}

describe("one observation format for live and video input", () => {
  it("places the same person, cup and activity from the same events", () => {
    for (const now of [1100, 1300, 2500, 3600, 5300, 6050, 6200, 7000]) {
      const rows = story.flatMap(event => deliveries(event, true));
      const video = recordedTwinEvidence(rows, sha, now, HOME, zones);
      const live = liveResidentEvidence(liveFrame(now), HOME, zones, now);
      expect(shown(live), `at ${now} ms`).toEqual(shown(video));
    }
    const carried = liveResidentEvidence(liveFrame(3600), HOME, zones, 3600);
    expect(carried).toMatchObject({ cup: null, grip: true, gripSubject: "cup_1", activity: { id: TABLE, withResident: false } });
    expect(liveResidentEvidence(liveFrame(1300), HOME, zones, 1300)).toMatchObject({
      cup: { id: TABLE, subject: "cup_1" }, person: seated, resident: { posture: "seated" }, activity: { id: TABLE, withResident: true } });
    expect(liveResidentEvidence(liveFrame(6200), HOME, zones, 6200)).toMatchObject({ cup: { id: SINK, surface: "basin" }, person: null });
  });

  it("reads the same observations from a live delivery as from the socket", () => {
    const fromBus = (now: number) => until(now).flatMap(event => deliveries(event, false))
      .flatMap(row => deliveryObservations(row, { kind: "live" })).reduce(observeTwin, {} as ResidentFrame);
    for (const now of [1300, 3600, 6200, 7000]) {
      const bus = fromBus(now), live = liveFrame(now);
      expect(shown(liveResidentEvidence(bus, HOME, zones, now)), `at ${now} ms`).toEqual(shown(liveResidentEvidence(live, HOME, zones, now)));
      expect(bus.robot).toEqual(live.robot);
      expect(liveTvScreen(television, HOME, bus.televisionPower, bus.televisionSight))
        .toBe(liveTvScreen(television, HOME, live.televisionPower, live.televisionSight));
    }
    expect(liveTvScreen(television, HOME, fromBus(2000).televisionPower, undefined)).toBe("on");
    expect(liveTvScreen(television, HOME, fromBus(3000).televisionPower, undefined)).toBe("off");
  });

  it("plays the robot's working motion from its state in either mode", () => {
    const rows = story.flatMap(event => deliveries(event, true));
    for (const now of [3000, 3600, 5100, 5900]) {
      expect(liveCloidMotion(liveFrame(now).robot, now), `at ${now} ms`).toEqual(recordedCloidMotion(rows, 0, now, false));
    }
    expect(liveCloidMotion(liveFrame(3600).robot, 3600)).toEqual({ clip: "CloidAct", seconds: .6 });
    expect(liveCloidMotion(liveFrame(5900).robot, 5900)).toEqual({ clip: "CloidAct", seconds: .7 });
    // Outside the working steps the live twin keeps driving and idling from the robot's measured movement.
    expect(liveCloidMotion(liveFrame(2900).robot, 2900)).toBeNull();
    expect(liveCloidMotion(liveFrame(7000).robot, 7000)).toBeNull();
    expect(recordedCloidMotion(rows, 0, 7000, true)).toEqual({ clip: "CloidDrive", seconds: 7 });
  });

  it("shows a live device command and the emptied cup, which only the delivery bus carries", () => {
    const frame = liveFrame(2500);
    expect(frame.inspectedAt).toBe(2000);
    const signals = liveTwinSignals(frame.televisionPower, [], new Set([television]), 2500, frame.commands);
    expect(signals.map(twinSignalText)).toContainEqual({ text: "TV 끄기 명령 전송", source: "기기 노드" });
    expect(liveTwinSignals(frame.televisionPower, [], new Set([television]), 2500)).not.toContainEqual(expect.objectContaining({ kind: "device-command" }));
    // A repeated poll of the same rows adds nothing.
    const again = deliveries(story[4]!, false).flatMap(row => deliveryObservations(row, { kind: "live" })).reduce(observeTwin, frame);
    expect(again).toBe(frame);
  });

  it("puts a cup the camera holder grips in the robot's hand unless a reviewed film has its own timing", () => {
    const carried = liveResidentEvidence(liveFrame(3600), HOME, zones, 3600);
    expect(cupGripOf(carried)).toEqual({ subject: "cup_1", grip: { holder: "cloid" } });
    expect(cupGripOf(liveResidentEvidence(liveFrame(1300), HOME, zones, 1300))).toBeNull();
    const reviewed = { ...carried, residentReplay: { home: "mokryeon_180b", film: "234c69038dcb24f0304aa198105d549edc66db3badb12b6c9bddcafa2a26c594", ms: 30000 } };
    expect(cupGripOf(reviewed)).toBeNull();
  });

  it("gives each kind of observation one shape, whichever input it came from", () => {
    const kinds = (list: TwinObservation[]) => list.map(seen => seen.kind);
    const fromSocket = story.flatMap(socket).flatMap(liveObservations);
    const fromFilm = story.flatMap(event => deliveries(event, true)).flatMap(row => deliveryObservations(row, { kind: "film", sha, startMs: 0 }));
    expect(kinds(fromSocket)).toEqual(["scene", "world", "power", "power", "robot", "scene", "robot", "scene", "world", "robot"]);
    expect(kinds(fromFilm)).toEqual(["scene", "world", "power", "inspected", "command", "power", "robot", "scene", "robot", "scene", "world", "robot"]);
    // The socket names the person's room by id and a delivery by label: the twin resolves either to the same room.
    const room = (name: string | null) => HOME.rooms.find(r => r.id === name || r.label === name)?.id ?? null;
    const strip = (seen: TwinObservation) => seen.kind === "scene" ? { ...seen, capturedAt: null }
      : seen.kind === "world" ? { ...seen, person: { ...seen.person, room: room(seen.person.room) } } : seen;
    expect(fromFilm.filter(seen => seen.kind !== "inspected" && seen.kind !== "command").map(strip)).toEqual(fromSocket.map(strip));
    // Another clip's rows have no place on this film's time axis.
    expect(story.flatMap(event => deliveries(event, true)).flatMap(row => deliveryObservations(row, { kind: "film", sha: "00".repeat(32), startMs: 0 }))
      .filter(seen => seen.kind === "scene" || seen.kind === "world" || seen.kind === "inspected")).toEqual([]);
  });
});

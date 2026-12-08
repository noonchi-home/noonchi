import type { ServerMessage } from "../../../src/contract/events";
import type { RobotState } from "../../../src/contract/machines";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import type { XZ } from "../../../src/contract/plan";
import { worldCup, type CupSample } from "./twin-cup-evidence";
import { commandPower, isPowerReadback, type SignalSource } from "./twin-signals";

type Power = "on" | "off";

/**
 * What the twin is told about the home, in one shape for both inputs: the live socket (/events) and the stored
 * deliveries of a session (/api/manual-learning/bus), which a film replays and the live dashboard also polls.
 * `at` is on the display's time axis in ms: the capture time when live, the offset in the clip for a film.
 */
export type TwinObservation =
  | { kind: "scene"; at: number; capturedAt: number | null; closer: boolean; relations: readonly SceneRelation[] }
  | { kind: "world"; at: number; person: TwinPerson; saidRoom?: { at_ms: number; room: string }; cups: readonly CupSample[] }
  /** The world has no camera frame any more. */
  | { kind: "world-lost" }
  | { kind: "power"; at: number; device: string; power: Power; source: SignalSource }
  | { kind: "robot"; at: number; state: RobotState["state"]; step: string | null }
  | { kind: "command"; at: number; key: string; device: string; power: Power }
  /** The user FSM judged that the cup became empty. */
  | { kind: "inspected"; at: number };

/** `room` is the room's id or its label, as the input gave it. A film recorded before count and since were stored has neither. */
export type TwinPerson = {
  visible: boolean; position: XZ | null; positionAt: number | null; room: string | null;
  count?: number; visibleSince?: number | null;
};

/** Where a delivery sits on the display's time axis. */
export type TwinClock =
  /** Camera rows by their offset in this clip. Rows no camera frame dates (robot, command, readback) by their time since the clip began. */
  | { kind: "film"; sha: string; startMs?: number }
  /** Capture time, and issue time for rows no camera frame dates. */
  | { kind: "live" };

const EMPTIED = "cup became empty";

export function liveObservations(message: ServerMessage): TwinObservation[] {
  if (message.type === "state") {
    const { state } = message;
    const source = state.readback?.source, power = state.twin.power;
    const at = source ? Date.parse(state.readback!.at) : NaN;
    return source && (power === "on" || power === "off") && Number.isFinite(at)
      ? [{ kind: "power", at, device: state.id, power, source: source as SignalSource }] : [];
  }
  if (message.type === "robot") return [{ kind: "robot", at: message.since_ms, state: message.state, step: message.step?.label ?? null }];
  if (message.type === "brain" && !message.replay && message.event.type === "observe") {
    const event = message.event, relations = event.scene?.relations;
    return relations ? [{ kind: "scene", at: event.captured_at_ms, capturedAt: event.captured_at_ms, closer: !!event.closer, relations }] : [];
  }
  if (message.type === "world") {
    const { person, frame_ms: at } = message.world;
    if (at === null) return [{ kind: "world-lost" }];
    const cups: CupSample[] = [];
    for (const object of message.world.objects ?? []) {
      if (object.cls !== "cup") continue;
      const { facts, gone_at_ms: goneAt } = object;
      if (object.status === "gone") {
        if (goneAt != null) cups.push({ kind: "elsewhere", subject: object.id, at: goneAt, capturedAt: goneAt });
      } else if (facts.place?.certainty === "confirmed") {
        const { value, at_ms: capturedAt } = facts.place;
        cups.push(worldCup(object.id, object.surface, value, capturedAt, capturedAt));
      }
    }
    return [{ kind: "world", at, cups, saidRoom: message.world.person_said_room, person: { visible: person.visible, position: person.position,
      positionAt: person.position_ms, room: person.room, count: person.count, visibleSince: person.visible ? person.since_ms : null } }];
  }
  return [];
}

export function deliveryObservations(row: StoredNodeDelivery, clock: TwinClock): TwinObservation[] {
  const film = clock.kind === "film" ? clock : null;
  /** A camera frame's place on the time axis, or undefined when it belongs to another clip. */
  const frameAt = (frame?: { ref: string; offsetMs: number; at_ms?: number } | null, captured?: number) => {
    if (!film) return frame?.at_ms ?? captured;
    return frame && frame.ref.replace(/^sha256:/, "") === film.sha ? frame.offsetMs : undefined;
  };
  /** A row no camera frame dates. */
  const issuedAt = () => !film ? row.issued_ms : film.startMs === undefined ? undefined : row.issued_ms - film.startMs;
  switch (row.topic) {
    case "/perception/scene": {
      const at = frameAt(row.recording, row.observed_ms);
      return row.relations && at !== undefined
        ? [{ kind: "scene", at, capturedAt: row.observed_ms ?? null, closer: row.scene_kind === "closer_scene", relations: row.relations }] : [];
    }
    case "/world/state": {
      const at = frameAt(row.recording, row.observed_ms);
      if (!row.spatial || at === undefined) return [];
      const { visible, position, room_label, count, since } = row.spatial.person;
      const cups: CupSample[] = [];
      for (const object of row.spatial.objects) {
        if (object.cls !== "cup") continue;
        const { place, gone } = object;
        const goneAt = frameAt(gone), placedAt = frameAt(place);
        if (object.status === "gone") {
          if (gone && goneAt !== undefined) cups.push({ kind: "elsewhere", subject: object.id, at: goneAt, capturedAt: gone.at_ms });
        } else if (place && placedAt !== undefined) {
          cups.push(worldCup(object.id, object.surface, place.value, placedAt, place.at_ms));
        }
      }
      return [{ kind: "world", at, cups, person: { visible, position, positionAt: position ? at : null, room: room_label,
        ...(count !== undefined && { count, visibleSince: visible ? frameAt(since) ?? null : null }) } }];
    }
    case "/userfsm/happened": {
      const at = frameAt(row.recording, row.observed_ms);
      return row.userfsm?.trigger === EMPTIED && at !== undefined ? [{ kind: "inspected", at }] : [];
    }
    case "/robot/changes": {
      const at = issuedAt();
      return row.robot_state !== undefined && at !== undefined
        ? [{ kind: "robot", at, state: row.robot_state, step: row.step?.label ?? null }] : [];
    }
    case "/device/changes": {
      if (!row.device_id || !isPowerReadback(row)) return [];
      const at = !film ? row.observed_ms ?? row.issued_ms : row.recording ? frameAt(row.recording) : issuedAt();
      return at === undefined ? [] : [{ kind: "power", at, device: row.device_id, power: row.power, source: row.state_source }];
    }
    case "/device/command": {
      const power = commandPower(row), at = issuedAt();
      return power && row.device_id && at !== undefined
        ? [{ kind: "command", at, key: `command:${row.command_id ?? row.id}`, device: row.device_id, power }] : [];
    }
    default: return [];
  }
}

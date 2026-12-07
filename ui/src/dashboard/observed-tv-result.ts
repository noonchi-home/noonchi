import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { lastWhere } from "./manual-timeline";

type Power = NonNullable<StoredNodeDelivery["power"]>;
type Sight = { power: Power; at: number; clip?: { ref: string; offsetMs: number } };
type Request = { id: string; power: Power; at: number; acknowledged: boolean };
type Device = { sight?: Sight; request?: Request; lastId: number; lastReceived: number };

function powerSight(event: StoredNodeDelivery): Sight | undefined {
  const at = event.observed_ms;
  if (!event.power || at === undefined || !Number.isFinite(at) || at > event.received_ms) return;
  if (event.state_source === "camera" && event.status === "confirmed")
    return { power: event.power, at };
  if (event.state_source === "video" && event.status === "observed" && event.recording &&
      Number.isSafeInteger(event.recording.offsetMs) && event.recording.offsetMs >= 0)
    return { power: event.power, at, clip: event.recording };
}

export function screenOffAfterCommand(deliveries: readonly StoredNodeDelivery[], offer: StoredNodeDelivery,
  recording: StoredNodeDelivery["recording"]): number | undefined {
  const device = offer.device_id;
  if (!device) return;
  const command = lastWhere(deliveries, row => row.session === offer.session && row.id > offer.id && row.device_id === device &&
    row.topic === "/device/command" && row.from === "act" && row.to === "devices");
  if (!command || command.command_id !== offer.task_id || command.status !== "requested" || command.message !== "TV 끄기 요청") return;

  let latest: { power: Power; at: number } | undefined;
  for (const row of deliveries) {
    if (row.session !== command.session || row.id <= command.id || row.received_ms < command.received_ms) continue;
    const at = row.observed_ms;
    if (at === undefined || !Number.isFinite(at) || at <= command.received_ms || at > row.received_ms ||
        (latest && at <= latest.at) || (recording && row.recording?.ref !== recording.ref)) continue;
    if (row.topic === "/device/changes" && row.from === "devices" && row.device_id === device) {
      const sight = powerSight(row);
      if (sight) latest = sight;
    }
    if (row.topic !== "/userfsm/happened" || row.from !== "userfsm") continue;
    const photo = row.userfsm?.sofa_viewing;
    if (photo?.frame_id && photo.t === at && photo.observation.kind === "screen_off" && photo.observation.device_id === device)
      latest = { power: "off", at };
  }
  return latest?.power === "off" ? latest.at : undefined;
}

export function observedTvResults(events: readonly StoredNodeDelivery[]) {
  const results = new Map<number, { power: Power; elapsedMs: number; requestId: string }>();
  const devices = new Map<string, Device>();
  for (const event of events) {
    if (!event.device_id || !event.session || !event.topic.startsWith("/device/")) continue;
    const key = JSON.stringify([event.session, event.device_id]);
    const device: Device = devices.get(key) ?? { lastId: -1, lastReceived: -Infinity };
    if (event.id <= device.lastId || event.received_ms < device.lastReceived) continue;
    device.lastId = event.id;
    device.lastReceived = event.received_ms;
    devices.set(key, device);

    const request = device.request;
    if (event.topic === "/device/command" && event.from === "act" && event.to === "devices") {
      const power = event.message === "TV 끄기 요청" ? "off" : event.message === "TV 켜기 요청" ? "on" : undefined;
      if (request && event.command_id === request.id && power === request.power) continue;
      device.request = undefined;
      if (request) device.sight = undefined; // A second command makes the subsequent change ambiguous.
      if (device.sight && power && device.sight.power !== power && event.command_id && event.status === "requested" &&
          device.sight.at <= event.received_ms && event.issued_ms <= event.received_ms)
        device.request = { id: event.command_id, power, at: event.received_ms, acknowledged: false };
      continue;
    }
    if (event.topic === "/device/result" && event.from === "devices" && event.to === "act" && request) {
      if (event.command_id !== request.id || (event.status !== "done" && event.status !== "unknown") ||
          (event.disposition !== "recording_received" && event.disposition !== "requested"))
        device.request = undefined;
      else request.acknowledged = true;
      continue;
    }
    if (event.topic === "/device/power_intent" && request && event.command_id !== request.id) {
      device.request = undefined;
      device.sight = undefined;
      continue;
    }
    if (event.topic !== "/device/changes" || event.from !== "devices") continue;
    const before = device.sight;
    const next = powerSight(event);
    if (!next) {
      if (event.power && event.power !== before?.power && (!request || event.command_id !== request.id)) {
        device.sight = undefined;
        device.request = undefined;
      }
      continue;
    }
    if (before && next.at <= before.at) continue;
    const sameSource = before && next.clip?.ref === before.clip?.ref &&
      (!next.clip || (before.clip && next.clip.offsetMs > before.clip.offsetMs));
    if (request && next.power === request.power && before?.power !== next.power && sameSource &&
        next.at > request.at && (!next.clip || request.acknowledged) && (!event.command_id || event.command_id === request.id))
      results.set(event.id, { power: next.power, elapsedMs: next.at - request.at, requestId: request.id });
    if (!sameSource || request?.power === next.power) device.request = undefined;
    device.sight = next;
  }
  return results;
}

/** 보이는 시점의 마지막 가전 전달(명령 또는 전원 변화)의 TV 결과. 같은 전원 변화를 world·brain·goal이 따로 받아도
 *  그 변화의 결과다(결과는 첫 전달에 붙는다). 마지막 전달이 새 명령이거나 결과가 없는 변화면 없다. */
export function latestTvResult(events: readonly StoredNodeDelivery[]) {
  let last: StoredNodeDelivery | undefined;
  for (let i = events.length - 1; i >= 0 && !last; i--) {
    const e = events[i]!;
    if (e.topic === "/device/command" || (e.topic === "/device/changes" && !!e.power)) last = e;
  }
  if (!last?.device_id || last.topic !== "/device/changes") return;
  const results = observedTvResults(events);
  const same = (e: StoredNodeDelivery) => e.topic === "/device/changes" && e.session === last.session &&
    e.device_id === last.device_id && e.power === last.power && e.observed_ms === last.observed_ms &&
    e.recording?.ref === last.recording?.ref && e.recording?.offsetMs === last.recording?.offsetMs;
  for (const e of events) {
    const result = same(e) ? results.get(e.id) : undefined;
    if (result) return { device: last.device_id, ...result };
  }
}

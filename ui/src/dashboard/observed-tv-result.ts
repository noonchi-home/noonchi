import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";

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

export function observedTvResults(events: readonly StoredNodeDelivery[]) {
  const results = new Map<number, { power: Power; elapsedMs: number }>();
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
      results.set(event.id, { power: next.power, elapsedMs: next.at - request.at });
    if (!sameSource || request?.power === next.power) device.request = undefined;
    device.sight = next;
  }
  return results;
}

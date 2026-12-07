import type { DeviceState } from "../../../src/contract/devices";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";
import type { SessionPoint } from "./manual-timeline";

export const TWIN_SIGNAL_DWELL_MS = 5400;

type Power = "on" | "off";
const signalNames = {relay:"중계기 신호", thinq:"ThinQ 신호", light_sensor:"센서 신호"} as const;
type SignalSource = keyof typeof signalNames;
type PowerReading = {at: number; power: Power; source: SignalSource};
export type TwinSignal = {key: string; device: string; at: number} & (
  {kind: "power"; power: Power; source: SignalSource} |
  {kind: "device-command"; power: Power} |
  {kind: "remote-sent"}
);
export type LiveTwinPower = ReadonlyMap<string, {last: number; transition: PowerReading}>;

const isPower = (value: unknown): value is Power => value === "on" || value === "off";
const isSignalSource = (value: string | undefined): value is SignalSource => !!value && Object.hasOwn(signalNames,value);
export const isPowerReadback = (row: StoredNodeDelivery): row is StoredNodeDelivery & { power: Power; state_source: SignalSource } =>
  row.topic === "/device/changes" && row.status === "confirmed" && isPower(row.power) && isSignalSource(row.state_source);

export function activeTwinSignals(signals: readonly TwinSignal[], now: number): TwinSignal[] {
  const current = new Map<string,TwinSignal>();
  for (const signal of signals) {
    if (signal.at > now || now - signal.at >= TWIN_SIGNAL_DWELL_MS) continue;
    const anchor = signal.kind === "power" ? signal.device : "cloid";
    if (signal.at >= (current.get(anchor)?.at ?? -Infinity)) current.set(anchor,signal);
  }
  return [...current.values()];
}

export function updateLiveTwinPower(previous: LiveTwinPower | undefined, state: DeviceState): LiveTwinPower | undefined {
  const source = state.readback?.source;
  const power = state.twin.power;
  if (!source || !isPower(power)) return previous;
  const at = Date.parse(state.readback.at);
  const before = previous?.get(state.id);
  if (!Number.isFinite(at) || at <= (before?.last ?? -Infinity)) return previous;
  const reading = {at,power,source};
  const next = new Map(previous);
  next.set(state.id,{last:at,transition:before?.transition.power === power ? before.transition : reading});
  return next;
}

function remoteSignal(row: TraceRow, at: number | null): TwinSignal[] {
  return row.event === "remote_sent" && row.state === "done" && row.refs.object_id && at !== null
    ? [{kind:"remote-sent",key:row.id,device:row.refs.object_id,at}] : [];
}

export function liveTwinSignals(power: LiveTwinPower | undefined, trace: readonly TraceRow[],
  televisions: ReadonlySet<string>, now: number): TwinSignal[] {
  const readbacks = [...power ?? []].map(([device,{transition}]): TwinSignal =>
    ({kind:"power",key:`${device}:${transition.at}`,device,...transition}));
  return activeTwinSignals([...trace.flatMap(row => remoteSignal(row,row.ended_ms)), ...readbacks]
    .filter(signal => televisions.has(signal.device)), now);
}

export function recordedTwinSignals(points: readonly SessionPoint[], device: string | null): TwinSignal[] {
  if (!device) return [];
  const signals: TwinSignal[] = [];
  const seen = new Set<string>();
  let power: Power | undefined;
  for (const point of points) {
    if (!point.playback) continue;
    const at = Math.round(point.playback.seconds * 1000);
    const revision = point.trace?.row;
    if (revision && !seen.has(revision.id)) {
      const [remote] = remoteSignal(revision,at);
      if (remote?.device === device) {
        seen.add(remote.key);
        signals.push(remote);
      }
    }
    const row = point.delivery;
    if (!row || row.device_id !== device) continue;
    if (row.topic === "/device/changes" && row.power) {
      if (row.status === "simulated" && row.state_source === "twin" && at === 0 && power === undefined) power = row.power;
      if (!isPowerReadback(row) || row.power === power) continue;
      power = row.power;
      signals.push({kind:"power",key:`delivery:${row.id}`,device,at,power,source:row.state_source});
    }
    if (row.topic === "/device/command" && row.status === "requested" && row.from === "act" && row.to === "devices") {
      const requested = row.message === "TV 끄기 요청" ? "off" : row.message === "TV 켜기 요청" ? "on" : undefined;
      const key = `command:${row.command_id ?? row.id}`;
      if (requested && !seen.has(key)) {
        seen.add(key);
        signals.push({kind:"device-command",key,device,at,power:requested});
      }
    }
  }
  return signals;
}

export function twinSignalText(signal: TwinSignal): {text: string; source: string} {
  if (signal.kind === "power") return {text:signal.power === "on" ? "TV 켜짐" : "TV 꺼짐",source:signalNames[signal.source]};
  if (signal.kind === "remote-sent") return {text:"TV 리모컨 신호 전송",source:"적외선"};
  return {text:signal.power === "on" ? "TV 켜기 명령 전송" : "TV 끄기 명령 전송",source:"기기 노드"};
}

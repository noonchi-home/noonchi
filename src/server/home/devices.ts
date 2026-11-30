// 집 실행 묶음의 가전 잇기(src/devices): twin 데이터 → 허브(신호 출처로 감쌈) → 가전 변화 기록, ThinQ 연결 바꾸기.
import type { PowerStamp } from "../../contract/devices.js";
import type { CameraInput, ManualEvidence } from "../../contract/manual-learning.js";
import type { RemoteRole } from "../../contract/ir.js";
import { sawRemoteOff, SignalHub, type RelayLink, type ThinqLink } from "../../devices/index.js";
import { HOUSEHOLD_KINDS } from "../../devices/kinds.js";
import { loadTwin } from "../../layout/index.js";
import { CHANGE_TEXT } from "../../world/labels.js";
import { startHub } from "../hubFactory.js";
import type { HistoryWriter } from "../../record/index.js";
import type { TwinData } from "../../layout/index.js";
import type { HomeCore } from "./core.js";
import type { HomeHistory } from "./index.js";
import type { HomeTrace } from "./trace.js";

/** 사람이 등록한 리모컨 전원 단추를 누른 뒤 이만큼 안에 우리 명령 없이 바뀐 TV 전원은 그 사람이 바꾼 것으로 본다.
 *  리허설에서 누름 → 전원 변화 시간을 로그(「리모컨 누름 → 전원 변화」)로 재고, 잰 값의 두 배가 이보다 크면 그 값으로 올린다. */
export const PRESS_LINK_MS = 15_000;

/** TV 전원을 누가 바꿨나: 우리 명령 도장이 있으면 눈치, 없고 PRESS_LINK_MS 안에 전원 단추를 눌렀으면 사용자, 그 밖(도장 없음 포함)은 모름(null). */
export function powerBy(stamp: PowerStamp | undefined, lastPress: number | null, now: number): "resident" | "noonchi" | null {
  if (!stamp) return null;
  if (stamp.command_id) return "noonchi";
  return lastPress !== null && now - lastPress <= PRESS_LINK_MS ? "resident" : null;
}

/** 가전마다 마지막 전원 단추 누름(시각·Agent Trace 리모컨 누름 줄). 전원 변화가 오면 누가 바꿨는지와 그 원인 줄을 준다. */
export class PressLink {
  private readonly last = new Map<string, { at: number; row: string | undefined }>();
  pressed(e: { device: string; role: RemoteRole }, at: number, row: string | undefined): void {
    if (e.role) this.last.set(e.device, { at, row });
  }
  who(device: string, stamp: PowerStamp | undefined, now: number): { by: "resident"; causeId?: string; pressMs: number } | { by: "noonchi" } | null {
    const press = this.last.get(device) ?? null;
    const by = powerBy(stamp, press?.at ?? null, now);
    if (by === "noonchi") return { by };
    return by === "resident" && press ? { by, ...(press.row ? { causeId: press.row } : {}), pressMs: now - press.at } : null;
  }
}

/** 리허설 측정 로그 「리모컨 누름 → 전원 변화」: 사람이 바꾼 변화이고 TV 전원이 켜짐·꺼짐으로 정해졌을 때만.
 *  리모컨을 누르면 적외선 TV가 앞선 확인을 멈추며 전원을 모름으로 먼저 내므로(src/devices/hub/ir.ts invalidate) 그 변화는 재지 않는다. */
export function pressLogLine(who: { by: "resident"; pressMs?: number } | { by: "noonchi" } | null, power: unknown, label: string): string | null {
  return who?.by === "resident" && who.pressMs !== undefined && (power === "on" || power === "off") ? `리모컨 누름 → 전원 변화 ${who.pressMs}ms: ${label}` : null;
}

/** twin 데이터를 읽고 허브를 띄워 신호 출처로 감싼 뒤 가전 변화를 기록에 잇는다. homeId가 없으면 기본 집. 실패하면 그대로 던진다(아직 닫을 것이 없다). */
export async function startDevices(core: HomeCore, homeId: string | undefined): Promise<void> {
  const { ctx } = core;
  const { env, log } = ctx;
  const twin = loadTwin(env.TWIN_STUDIO_DIR, { home: homeId });
  log(`twin 데이터: 집 ${twin.home.id}(${twin.home.name}) · ${twin.source} (${twin.dir}) · 기기 ${twin.devices.length}개 · 방 ${twin.rooms.length}개`);
  for (const w of twin.warnings) log(`[경고] ${w}`);

  const started = await startHub(twin, { env, log, importer: ctx.importer, matter: { log, ...ctx.matter },
    memoryNow: ctx.clock ? () => new Date(core.nowMs()) : undefined });
  const signals = new SignalHub(started.hub, ctx.sources(twin.home.id, twin.devices.map((d) => d.id)));
  const none = Object.keys(signals.sources()).length;
  if (none > 0) log(`신호 출처: 신호 없음 ${none}개(상태를 모름으로 보임)`);
  // 가전 변화 기록: 시작 상태는 기억만 하고, 그 뒤 바뀐 값을 적는다
  const specOf = new Map(twin.devices.map((d) => [d.id, d]));
  const { history } = ctx;
  for (const s of signals.states()) history.device(s, { initial: true, label: specOf.get(s.id)?.label, kind: specOf.get(s.id)?.kind });
  const presses = new PressLink();
  core.tvPowerActor = device => presses.who(device, signals.powerStamp(device), core.nowMs())?.by === "resident" ? "resident" : "unknown";
  const unsubHistory = wireDeviceTrace(signals, { trace: () => core.trace, history, specOf, nowMs: () => core.nowMs(), log,
    cameraAt: at => core.phone?.cameraInput("live:" + core.epoch.boot, at) }, presses);
  core.twin = twin;
  core.started = started;
  core.signals = signals;
  core.specOf = specOf;
  core.unsubHistory = unsubHistory;
}

/** 허브의 가전 변화와 리모컨 사건을 기록 줄과 Agent Trace에 잇는다(서버 startDevices와 합성 재생이 함께 쓴다). 구독 끊기를 돌려준다. */
export function wireDeviceTrace(signals: SignalHub, o: {
  trace: () => HomeTrace | undefined;
  history: Pick<HomeHistory, "device"> & { write: Pick<HistoryWriter, "add"> };
  specOf: Map<string, TwinData["devices"][number]>;
  nowMs: () => number;
  cameraAt?: (at: number) => CameraInput | undefined;
  log: (m: string) => void;
}, presses = new PressLink()): () => void {
  const { history, specOf, log } = o;
  const lastLit = new Map<string, ManualEvidence>();
  const unsub = signals.subscribe((s) => {
    const spec = specOf.get(s.id);
    const stamp = signals.powerStamp(s.id);
    const tv = spec?.kind === HOUSEHOLD_KINDS.viewerPower;
    const proof = s.vision?.evidence?.power;
    const evidence = tv && s.vision?.applied && proof?.explicit && s.vision.twin.power === s.twin.power
      ? o.cameraAt?.(proof.seenAt)?.evidence : undefined;
    const before = lastLit.get(s.id);
    const residentOff = s.twin.power === "off" && stamp && !stamp.command_id && before && evidence && o.cameraAt &&
      before.ref === evidence.ref && before.medium === evidence.medium && before.offsetMs < evidence.offsetMs &&
      sawRemoteOff(s, evidence, o.cameraAt);
    if (s.twin.power === "on" && evidence) lastLit.set(s.id, evidence);
    else lastLit.delete(s.id);
    const who: { by: "resident"; causeId?: string; pressMs?: number } | { by: "noonchi" } | null = !tv ? null : presses.who(s.id, stamp, o.nowMs())
      ?? (residentOff ? { by: "resident" as const } : null);
    history.device(s, { label: spec?.label, kind: spec?.kind, ...(who ? { by: who.by } : {}),
      ...(who?.by === "noonchi" && stamp?.command_id ? { commandId: stamp.command_id } : {}) });
    const pressed = pressLogLine(who, s.twin.power, spec?.label ?? s.id);
    if (pressed) log(pressed);
    // 그 전원 변화를 낸 우리 명령(전원 도장이 지금 전원과 같을 때만): Agent Trace에서 그 요청 활동에 넣는다
    o.trace()?.device(s, spec?.kind, false, stamp?.command_id && stamp.power === s.twin.power ? stamp.command_id : undefined,
      who?.by === "resident" ? { by: who.by, ...(who.causeId ? { causeId: who.causeId } : {}) } : undefined);
  });
  // 리모컨 사건(허브가 쏜 단추·사람이 누른 등록 단추)도 가전 변화처럼 관찰을 켜지 않아도 트레이스에 남긴다.
  // 사람이 누른 전원 단추는 기억해 뒤이은 전원 변화를 그 사람이 바꾼 것으로 잇고, 기록 줄도 남긴다
  signals.onRemote = (e) => {
    const row = o.trace()?.remote(e, specOf.get(e.device)?.kind);
    if (e.kind !== "pressed" || !e.role) return;
    presses.pressed(e, o.nowMs(), row?.id);
    history.write.add("device", o.nowMs(), CHANGE_TEXT.remotePressed(specOf.get(e.device)?.label ?? e.device),
      { subject: e.device, data: { by: "resident", role: e.role } }).catch((err: Error) => log(`[경고] 기록 DB에 쓰지 못했어요: ${err.message}`));
  };
  return unsub;
}

/** ThinQ 연결을 바꾼다(실제 모드). 이전 연결은 멈추고, 새 연결은 붙인 뒤 읽기를 시작한다. null이거나 닫힌 집이면 뗀다. */
export function setLink(core: HomeCore, next: ThinqLink | null): void {
  core.link?.stop();
  core.link = core.closed ? null : next;
  core.signals.setLink(core.link);
  core.link?.start().catch((e) => core.ctx.log(`[경고] ThinQ 읽기를 시작하지 못했어요: ${(e as Error).message}`));
}

/** TV 중계 연결을 바꾼다(실제 모드). 이전 연결은 멈추고, 새 연결은 붙인 뒤 읽기를 시작한다. null이거나 닫힌 집이면 뗀다.
 *  주소·토큰·짝·읽기 간격이 같은 연결이면 그대로 둔다(설정을 다시 저장할 때마다 새로 읽지 않게). */
export function setRelay(core: HomeCore, next: RelayLink | null): void {
  if (next && core.relay && !core.closed && core.relay.sameAs(next)) return;
  core.relay?.stop();
  core.relay = core.closed ? null : next;
  core.signals.setRelay(core.relay);
  core.relay?.start().catch((e) => core.ctx.log(`[경고] TV 중계 읽기를 시작하지 못했어요: ${(e as Error).message}`));
}

import type { CommandResult, SightEvidence } from "../../contract/devices.js";

type Power = "on" | "off";
export interface IrConfig {
  device: string;
  port: string;
  codes: Partial<Record<Power | "toggle", string>>;
  offBelow: number;
  onAbove: number;
  holdMs: number;
  /** Time to confirm "on" from the request. A TV screen can take several seconds to light up. */
  confirmOnMs: number;
  /** Time to confirm "off" from the request. Two explicit camera photos 1 s apart, each with about 1.7 s of VLM latency, can take up to about 4.7 s. */
  confirmOffMs: number;
}
/** Starting values for a 10-bit light sensor. Each home can supply its measured thresholds. */
export const IR_DEFAULTS = {
  offBelow: 180,
  onAbove: 420,
  holdMs: 600,
  confirmOnMs: 8000,
  confirmOffMs: 8000,
} as const satisfies Pick<IrConfig, "offBelow" | "onAbove" | "holdMs" | "confirmOnMs" | "confirmOffMs">;

interface Connection { send(line: string): void; close(): void }
export type IrPort = (port: string, received: (line: string) => void, lost: (reason?: "busy") => void) => Connection;

interface Pending {
  target: Power;
  code: string;
  id: string | null;
  sentAt: number | null;
  timer: ReturnType<typeof setTimeout>;
  finish(result: CommandResult): void;
}
const SAMPLE_GAP_MS = 350;
const SENSOR_SILENCE_MS = 1500;
const PHOTO_MAX_MS = 5000;
const refused = (error: string): CommandResult => ({ ok: false, outcome: "not_sent", error });

/** A transmission only starts the readback window. Neither an echo nor a remote key proves power. */
export class IrTv {
  power: Power | null = null;
  confirmedBy: "camera" | "light_sensor" | null = null;
  online = false;
  updatedAt = Date.now();
  private confirmedAt = -Infinity;
  private evidenceAfter = -Infinity;
  private lastPhoto = -Infinity;
  private photoAfterReset: { power: Power; first: number } | null = null;
  private lastLight = -Infinity;
  private band: { power: Power; since: number } | null = null;
  private pending: Pending | null = null;
  private connection?: Connection;
  private closed = false;

  constructor(readonly config: IrConfig,
    private readonly change: (commandId: string | null) => void,
    private readonly intent: (power: Power, commandId: string | null) => void) {}

  start(open: IrPort) {
    this.connection = open(this.config.port, line => this.receive(line), () => this.stop());
    if (this.closed) this.connection.close();
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    this.online = false;
    this.invalidate("TV 연결이 끊겨 전원을 확인하지 못했어요.");
    this.connection?.close();
  }

  private invalidate(reason: string, missingConfirmation = false) {
    this.finish({ ok: false, outcome: missingConfirmation && this.pending?.sentAt != null ? "unverified" : "failed", error: reason });
    this.power = null;
    this.confirmedBy = null;
    this.confirmedAt = -Infinity;
    this.evidenceAfter = Date.now();
    this.photoAfterReset = null;
    this.band = null;
    this.updatedAt = Date.now();
    this.change(null);
  }

  private finish(result: CommandResult) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.finish(result);
  }

  command(target: Power, id: string | null): Promise<CommandResult> {
    if (!this.online || !this.connection) return Promise.resolve(refused("TV 송신기가 연결되지 않았어요."));
    if (this.pending) return Promise.resolve(refused("앞선 TV 명령의 결과를 확인하고 있어요."));
    const known = Date.now() - this.confirmedAt <= PHOTO_MAX_MS ? this.power : null;
    if (known === target) {
      if (!id) this.change(null);
      return Promise.resolve({ ok: true, outcome: "done" });
    }
    // 전용 켜기·끄기 단추가 없으면 등록한 전원 단추를 보낸다: 빛 센서 없이 어느 회사 TV든 된다(사용자 결정 2026-11-28).
    // 이미 그 상태라고 알면 위에서 끝나므로 꺼진 TV에 전원 신호를 보내 켜 버리지 않는다. 보낸 뒤 확인은 카메라·센서가 한다
    const code = this.config.codes[target] ?? this.config.codes.toggle;
    if (!code) return Promise.resolve(refused("등록한 TV 전원 단추가 없어요."));
    return new Promise(resolve => {
      // An unknown starting state cannot establish ownership of a transition. A last known power that is only old (the phone looked away) still can.
      this.pending = { target, code, id: this.power === null ? null : id, sentAt: null, finish: resolve,
        timer: setTimeout(() => this.invalidate("보낸 뒤 TV 전원을 확인하지 못했어요.", true),
          target === "on" ? this.config.confirmOnMs : this.config.confirmOffMs) };
      this.band = null;
      if (!id) this.change(null);
      this.intent(target, id);
      try {
        this.connection!.send("send " + code);
      } catch {
        this.stop();
      }
    });
  }

  private receive(line: string) {
    if (this.closed) return;
    if (line === "boot") {
      this.online = false;
      this.invalidate("TV 송신기가 다시 시작했어요.");
      return;
    }
    if (line === "ready") {
      if (!this.online) {
        this.online = true;
        this.change(null);
      }
      return;
    }
    if (!this.online) return;
    // 아두이노 시리얼 한 줄: <머리> <값> (머리는 remote·sent·light, 가전 종류가 아니다)
    const [head, value, extra] = line.split(" ");
    if (!value || extra !== undefined) return;
    if (head === "remote" && Object.values(this.config.codes).includes(value)) {
      this.invalidate("리모컨을 직접 눌러 앞선 명령 확인을 멈췄어요.");
    } else if (head === "sent" && this.pending?.code === value && this.pending.sentAt === null) {
      this.pending.sentAt = Date.now();
      this.photoAfterReset = null;
      this.band = null;
    } else if (head === "light") {
      if (value === "none") {
        this.lastLight = -Infinity;
        this.band = null;
      } else if (/^\d{1,4}$/.test(value) && Number(value) <= 1023) this.light(Number(value));
    }
  }

  private light(value: number) {
    const now = Date.now();
    const elapsed = now - this.lastLight;
    this.lastLight = now;
    const power = value >= this.config.onAbove ? "on" : value <= this.config.offBelow ? "off" : null;
    if (!power) { this.band = null; return; }
    if (this.band?.power !== power || elapsed > SAMPLE_GAP_MS) this.band = { power, since: now };
    if (now - this.band.since >= this.config.holdMs) this.confirm(power, this.band.since, now, "light_sensor");
  }

  see(power: unknown, capturedAt: number, evidence?: SightEvidence) {
    const now = Date.now();
    if (!this.online || (power !== "on" && power !== "off") || !evidence?.explicit ||
        now - this.lastLight <= SENSOR_SILENCE_MS || capturedAt <= this.lastPhoto ||
        capturedAt > now || now - capturedAt > PHOTO_MAX_MS) return;
    this.lastPhoto = capturedAt;
    const cutoff = Math.max(this.evidenceAfter, this.pending?.sentAt ?? -Infinity);
    if ((this.pending && this.pending.sentAt === null) || capturedAt < cutoff) return;
    if (evidence.seenAt < cutoff) {
      // The world supplies the first frame of its whole stable run. Count two new
      // captures from that run when it straddles a remote press or transmission.
      const previous = this.photoAfterReset;
      this.photoAfterReset = {power, first:evidence.seenAt};
      if (!previous || previous.power !== power || previous.first !== evidence.seenAt) return;
      this.confirm(power, cutoff, capturedAt, "camera");
    } else {
      this.photoAfterReset = null;
      this.confirm(power, evidence.seenAt, capturedAt, "camera");
    }
  }

  private confirm(power: Power, from: number, at: number, source: "camera" | "light_sensor") {
    if (at < this.confirmedAt || from < this.evidenceAfter) return;
    const p = this.pending;
    if (p && (p.sentAt === null || from < p.sentAt)) return;
    this.confirmedAt = at;
    this.confirmedBy = source;
    const matched = p?.target === power;
    const changed = this.power !== power;
    this.power = power;
    if (!matched && !changed) return;
    this.updatedAt = at;
    this.change(matched ? p.id : null);
    if (matched) this.finish({ ok: true, outcome: "done" });
  }
}

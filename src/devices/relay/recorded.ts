// 녹화 읽기 연결의 중계 쪽: 영상과 함께 둔 녹화 가전 신호(영상에서 확인한 순간만, 근거 프레임과 함께)를 그 영상의 재생 위치에 맞춰 중계 상태로 돌려준다.
// RelayLink(src/devices/relay/link.ts)가 실제 중계 클라이언트 자리에 그대로 쓴다. 허브·/device/changes부터 뒤는 실시간 중계와 같은 길이고,
// 읽은 값에 녹화 원본 위치를 실어 근거가 그 영상 위치가 된다(src/devices/power-evidence.ts powerEvidence).
// 우리 명령(켜기·끄기)은 실제 TV처럼 받아 그 재생 위치부터 그 값으로 읽힌다. 그 뒤 녹화에 신호가 있으면 그 신호가 이긴다.
import type { RelayCommandResult, RelayState } from "./client.js";

/** 녹화 가전 신호 하나: 기기(트윈 id), 전원, 녹화 원본 위치(ms), 그 위치의 원본 프레임 번호, 영상에서 본 것. */
export interface RecordedSignal { device: string; power: "on" | "off"; offsetMs: number; frame: number; seen: string }
/** 영상 옆 녹화 가전 신호 파일(<원본>.signals.json): 원본(sha256:…)과 신호들. */
export interface RecordedSignals { source: string; signals: RecordedSignal[] }

type Position = { ref: string; offsetMs: number };

/** 녹화 가전 신호 파일 내용을 확인한다. 틀리면 던진다. */
export function recordedSignals(raw: unknown): RecordedSignals {
  const f = raw as RecordedSignals;
  if (!f || typeof f.source !== "string" || !/^sha256:[0-9a-f]{64}$/.test(f.source) || !Array.isArray(f.signals) || !f.signals.length)
    throw new Error("녹화 가전 신호 파일에 원본(sha256:…)과 신호가 있어야 해요.");
  for (const s of f.signals) {
    if (!s || typeof s.device !== "string" || !s.device || (s.power !== "on" && s.power !== "off") || !Number.isSafeInteger(s.offsetMs) || s.offsetMs < 0
      || !Number.isSafeInteger(s.frame) || s.frame < 0 || typeof s.seen !== "string" || !s.seen.trim())
      throw new Error("녹화 가전 신호마다 기기·전원(on/off)·원본 위치(ms)·근거 프레임·본 것이 있어야 해요.");
  }
  return { source: f.source, signals: [...f.signals].sort((a, b) => a.offsetMs - b.offsetMs) };
}

export class RecordedRelay {
  private readonly ours = new Map<string, { power: "on" | "off"; offsetMs: number }>();
  /** playing: 지금 재생 중인 녹화 원본과 위치(재생 중이 아니면 null). */
  constructor(readonly file: RecordedSignals, private readonly playing: () => Position | null) {}

  /** 이 파일이 신호를 가진 기기들. */
  devices(): string[] {
    return [...new Set(this.file.signals.map((s) => s.device))];
  }

  async state(target: string): Promise<RelayState> {
    const at = this.playing();
    if (!at || at.ref !== this.file.source) return { power: "unknown" };
    const seen = this.file.signals.filter((s) => s.device === target && s.offsetMs <= at.offsetMs).at(-1);
    const ours = this.ours.get(target);
    const last = ours && ours.offsetMs <= at.offsetMs && (!seen || ours.offsetMs >= seen.offsetMs) ? ours : seen;
    // 녹화에서 확인한 순간(또는 우리 명령) 전은 모른다
    return last ? { power: last.power, recording: { ref: at.ref, offsetMs: last.offsetMs } } : { power: "unknown" };
  }

  async command(type: "on" | "off", target: string): Promise<RelayCommandResult> {
    const at = this.playing();
    if (!at || at.ref !== this.file.source) return { ok: false, outcome: "not_sent", error: "이 녹화를 재생하는 중이 아니에요." };
    this.ours.set(target, { power: type, offsetMs: at.offsetMs });
    return { ok: true, outcome: "done", power: type };
  }
}

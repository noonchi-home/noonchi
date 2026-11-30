// 엔진 프레임 메모리 고리(기본 20초, 100ms 간격이면 약 200장). 디스크에 쓰지 않는다. 직전 프레임과 SHA-256이 같으면 새 프레임으로 넣지 않는다
// (멈춘 카메라가 같은 사진을 보내면 새로 본 것이 아니다). 붙잡은 장면을 다시 보낸 프레임(held)만 resendAfterMs 간격마다 넣는다.
// 가장 새 프레임보다 keepMs 넘게 앞서 찍힌 프레임(늦게 온 프레임)도 넣지 않는다.
import { createHash } from "node:crypto";
import type { EngineFrame } from "../contract/observe.js";


export const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** 촬영 시각(src/shared/capture-time.ts): 표시 장면(src/phone/server.ts)도 같은 규칙이다. */
export { captureTime } from "../shared/capture-time.js";

interface CupSequence {
  carried(frame: EngineFrame): boolean;
  atSink(frame: EngineFrame): boolean;
}

export class FrameRing {
  private list: EngineFrame[] = [];
  private lastSha: string | null = null;
  private duplicates = 0;
  private stream?: string;
  private offsetMs?: number;
  private segment = 0;
  private readonly segments = new WeakMap<EngineFrame, number>();
  private readonly stationary = new WeakSet<EngineFrame>();
  constructor(private readonly keepMs = 20_000) {}

  /** 버린 중복 수. */
  get dropped(): number {
    return this.duplicates;
  }

  /** 넣으면 added. 직전 프레임과 같은 사진이면 duplicate, 고리 범위보다 앞서 찍혔으면 stale(둘 다 넣지 않음).
   *  resendAfterMs: 붙잡은 장면 다시 보내기. 같은 사진이어도 가장 새 프레임보다 이만큼 뒤에 찍혔으면 넣는다. */
  push(f: EngineFrame, opts: { resendAfterMs?: number; stream?: string; offsetMs?: number; indexedFrame?: boolean } = {}): "added" | "duplicate" | "stale" {
    const newest = this.list.at(-1)?.capturedAtMs;
    const resend = opts.resendAfterMs !== undefined && newest !== undefined && f.capturedAtMs - newest >= opts.resendAfterMs;
    const rewound = opts.offsetMs !== undefined && this.offsetMs !== undefined && opts.offsetMs < this.offsetMs;
    const switched = opts.stream !== this.stream || rewound;
    const differentSourceFrame = opts.indexedFrame && opts.offsetMs !== this.offsetMs;
    if (!switched && f.sha256 === this.lastSha && !resend && !differentSourceFrame) {
      this.duplicates++;
      return "duplicate";
    }
    if (newest !== undefined && newest - f.capturedAtMs > this.keepMs) return "stale";
    if (switched) this.segment++;
    if (opts.resendAfterMs !== undefined || (!switched && opts.offsetMs !== undefined && opts.offsetMs === this.offsetMs))
      this.stationary.add(f);
    this.segments.set(f, this.segment);
    this.stream = opts.stream;
    this.offsetMs = opts.offsetMs;
    this.lastSha = f.sha256;
    let i = this.list.length;
    while (i > 0 && this.list[i - 1]!.capturedAtMs > f.capturedAtMs) i--;
    this.list.splice(i, 0, f);
    const last = this.list.at(-1)!.capturedAtMs;
    this.list = this.list.filter((x) => last - x.capturedAtMs <= this.keepMs);
    return "added";
  }

  get(id: string): EngineFrame | undefined {
    return this.list.find((f) => f.id === id);
  }

  frames(): readonly EngineFrame[] {
    return this.list;
  }

  /** 컵 운반 뒤 개수대에 선 사람의 짧은 동작은 기존 창 안의 원본 최대 3장으로 더 본다. */
  window(frame: EngineFrame, count: number, spanMs: number, cup?: CupSequence): EngineFrame[] {
    const segment = this.segments.get(frame);
    const history = this.list.filter(f => f !== frame && this.segments.get(f) === segment &&
      f.capturedAtMs <= frame.capturedAtMs && frame.capturedAtMs - f.capturedAtMs < spanMs);
    const anchors = history.filter(f => f.vlm !== false);
    const base = [...anchors.slice(Math.max(0, anchors.length - (Math.max(1, count) - 1))), frame];
    if (!cup || base.length < 2 || this.stationary.has(frame)) return base;
    const end = base.findLastIndex(f => !this.stationary.has(f) && cup.atSink(f));
    if (end < 1 || end < base.length - 2 || !base.slice(0, end).some(f => !this.stationary.has(f) && cup.carried(f))) return base;
    const start = base[end - 1]!.capturedAtMs;
    const quarter = (base[end]!.capturedAtMs - start) / 4;
    const candidates = history.filter(f => f.vlm === false && !this.stationary.has(f) &&
      start < f.capturedAtMs && f.capturedAtMs < base[end]!.capturedAtMs);
    const used = new Set(base.map(f => f.sha256));
    const detail: EngineFrame[] = [];
    for (let i = 1; i <= 3; i++) {
      const at = start + i * quarter;
      const closest = candidates.filter(f => !used.has(f.sha256) && Math.abs(f.capturedAtMs - at) <= quarter / 2)
        .sort((a,b) => Math.abs(a.capturedAtMs - at) - Math.abs(b.capturedAtMs - at))[0];
      if (closest) {
        detail.push(closest);
        used.add(closest.sha256);
      }
    }
    return [...base.slice(0,end), ...detail, ...base.slice(end)];
  }
}

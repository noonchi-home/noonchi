import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { KeywordSource, PhotoKeywordCompletion, PhotoKeywordResult } from "../contract/photo-keywords.js";
import type { WorldChange } from "../contract/world.js";
import type { FrameHeader } from "../phone/index.js";
import { captureTime } from "../shared/capture-time.js";
import { keywordClock } from "../shared/keyword-time.js";

export const PHOTO_KEYWORD_FRAME_MS = 200;
const REPLAY_QUEUE_BYTES = 128 * 1024 * 1024;
const CAPTURE_OFFSETS = 2048;
const HEARD_MS = 10_000;

export function keywordSource(raw: string | undefined): KeywordSource {
  const source = raw?.trim() || "world";
  if (source === "world" || source === "yolo") return source;
  throw new Error("KEYWORD_SOURCE must be world or yolo");
}

type Point = [number, number, number];
export interface KeywordCamera {
  center: Point;
  axes: [Point, Point, Point];
  intrinsic: [Point, Point, Point];
  size: [number, number];
}

export interface KeywordContext {
  room?: string | null;
  tv_on?: boolean | null;
  tvSinceEpoch?: number;
}

export interface KeywordFrame extends Pick<KeywordContext, "room" | "tv_on"> {
  at_ms: number;
  epoch_ms: number;
  jpeg_base64: string;
  session: string;
  offset_minutes: number;
  clip?: string;
  camera?: KeywordCamera;
  room_at_ms?: number;
  tv_at_ms?: number;
}

export interface KeywordWorker {
  analyze(frame: KeywordFrame): Promise<{ at_ms: number; text: string | null; judgment_ms?: number }>;
  close(): Promise<void>;
}

interface Sample {
  jpeg: Buffer;
  at: number;
  epoch: number;
  receivedAtMonotonic: number;
  camera: KeywordCamera | undefined;
  context: KeywordContext | undefined;
  roomSinceEpoch: number | undefined;
}

interface ReplayStats {
  offsets: Map<number, number>;
  buckets: number;
  processed: number;
  judgments: number;
  lastProcessed: number | null;
  maxDelay: number | null;
}

type ReplayEnd = "disconnect" | "rewind" | "connection_change" | "source_change" | "shutdown";

interface Session {
  id: string;
  connection: number;
  cameraEpoch: string | undefined;
  clip: string | undefined;
  start: number;
  firstAt: number;
  origin: number;
  last: number;
  bucket: number;
  pending: Sample[];
  pendingBytes: number;
  replay?: ReplayStats;
  suppliedRoom?: string | null;
  suppliedPower?: boolean | null;
  roomUnknownAt?: number;
  powerUnknownAt?: number;
  error?: string;
}

function frameTime(session: Session, sample: Sample, when: number | undefined, unknownAt: number | undefined): number | undefined {
  if (when === undefined || when > sample.epoch || (unknownAt !== undefined && when <= unknownAt)) return;
  const offset = session.replay?.offsets.get(when) ?? sample.at - (sample.epoch - when);
  return Math.max(session.firstAt, Math.min(sample.at, offset));
}

export class PhotoKeywords {
  private current: Session | undefined;
  private running: Promise<void> | undefined;
  private latestEndedConnection = Number.NEGATIVE_INFINITY;
  private heard: WorldChange[] = [];
  private roomChange: { room: string; at: number } | undefined;
  private closed = false;

  constructor(private readonly o: {
    worker: KeywordWorker;
    offsetMinutes: number;
    contextAt?: (epoch: number) => KeywordContext;
    onSession?: (session: string) => void;
    publish: (result: PhotoKeywordResult) => Promise<void>;
    complete: (result: PhotoKeywordCompletion) => void;
    log: (message: string) => void;
  }) {}

  onEngine(jpeg: Buffer, header: FrameHeader, receivedAt: number, connection: number, camera?: KeywordCamera): void {
    if (this.closed) return;
    const { captured_at: capturedAt, time_err_ms: timeErrMs, media } = header;
    const epoch = captureTime({ receivedAtMs: receivedAt, capturedAt, timeErrMs }).atMs;
    if (epoch < 0 || !Number.isSafeInteger(epoch)) return;
    const at = media?.offsetMs ?? epoch;
    const clip = media?.clip;
    let session = this.current;
    if (session && connection < session.connection) return;
    if (!session || session.connection !== connection || session.cameraEpoch !== header.epoch || session.clip !== clip || (media && at < session.last)) {
      if (session) {
        const reason = session.connection !== connection ? "connection_change"
          : session.cameraEpoch !== header.epoch || session.clip !== clip ? "source_change" : "rewind";
        this.logReplay(session, reason);
        session.pending.length = 0;
        this.heard = [];
        this.roomChange = undefined;
      }
      this.current = session = { id: randomUUID(), connection, cameraEpoch: header.epoch, clip, start: clip ? 0 : at, origin: epoch - at,
        firstAt: at, last: at, bucket: -1, pending: [], pendingBytes: 0,
        replay: clip ? { offsets: new Map(), buckets: 0, processed: 0, judgments: 0, lastProcessed: null, maxDelay: null } : undefined };
      this.o.onSession?.(session.id);
    }
    if (at < session.last) return;
    session.last = at;
    const offsets = session.replay?.offsets;
    if (offsets) {
      offsets.set(epoch, at);
      const first = offsets.keys().next();
      if (offsets.size > CAPTURE_OFFSETS && !first.done) offsets.delete(first.value);
    }
    const bucket = Math.floor((at - session.start) / PHOTO_KEYWORD_FRAME_MS);
    if (bucket <= session.bucket) return;
    session.bucket = bucket;
    if (session.replay) session.replay.buckets++;
    if (session.error !== undefined) return;
    if (!media) {
      session.pending.length = 0;
      session.pendingBytes = 0;
    }
    session.pendingBytes += jpeg.length;
    if (session.pendingBytes > REPLAY_QUEUE_BYTES) {
      this.fail(session, "photo keyword worker could not keep up with video playback");
      return;
    }
    const context = this.o.contextAt?.(epoch);
    if (context?.room === null && this.roomChange && this.roomChange.at <= epoch) this.roomChange = undefined;
    const room = this.roomChange;
    const receivedAtMonotonic = performance.now() - Math.max(0, Date.now() - receivedAt);
    session.pending.push({ jpeg, at, epoch, receivedAtMonotonic, camera, context, roomSinceEpoch: room?.room === context?.room ? room?.at : undefined });
    this.running ??= this.run().finally(() => { this.running = undefined; });
  }

  changes(list: readonly WorldChange[]): void {
    for (const change of list) {
      if (change.kind === "heard") this.heard.push(change);
      if (change.kind === "person_room" && change.room && (!this.roomChange || this.roomChange.at <= change.at_ms))
        this.roomChange = { room: change.room, at: change.at_ms };
    }
  }

  async endConnection(connection: number, expectsFrames = false): Promise<void> {
    const session = this.current;
    if (this.closed) return;
    const alreadyEnded = connection <= this.latestEndedConnection;
    this.latestEndedConnection = Math.max(this.latestEndedConnection, connection);
    if (session?.connection !== connection) {
      if (expectsFrames && !session && !alreadyEnded) this.o.complete({ at_ms: 0, status: "error", error: "video sent no engine frames" });
      return;
    }
    if (session.clip) {
      await this.running;
      if (this.current !== session) return;
      this.logReplay(session, "disconnect");
      if (session.error === undefined) this.o.complete({ at_ms: session.last, status: "ok" });
    }
    this.current = undefined;
    this.heard = [];
    this.roomChange = undefined;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.current) this.logReplay(this.current, "shutdown");
    this.current = undefined;
    await this.o.worker.close();
    await this.running;
  }

  private logReplay(session: Session, reason: ReplayEnd): void {
    const replay = session.replay;
    if (!replay) return;
    const expected = session.bucket - Math.floor(session.firstAt / PHOTO_KEYWORD_FRAME_MS) + 1;
    this.o.log(`[photo-keywords] replay ${JSON.stringify({ clip: session.clip, session: session.id, reason,
      first_offset_ms: session.firstAt, last_offset_ms: session.last, expected_buckets: expected,
      observed_buckets: replay.buckets, missing_buckets: expected - replay.buckets, processed_samples: replay.processed,
      judgment_texts: replay.judgments, last_processed_offset_ms: replay.lastProcessed,
      receive_to_publish_max_ms: replay.maxDelay, unsubmitted_tail: "unknown" })}`);
  }

  private fail(session: Session, error: string): void {
    if (this.current !== session || session.error !== undefined) return;
    session.error = error;
    session.pending.length = 0;
    session.pendingBytes = 0;
    this.o.log(`[photo-keywords] ${error}`);
    if (session.clip) this.o.complete({ at_ms: session.last, status: "error", error });
  }

  private async run(): Promise<void> {
    while (this.current) {
      const session = this.current;
      const sample = session.pending.shift();
      if (!sample) return;
      session.pendingBytes -= sample.jpeg.length;
      try {
        const { room, tv_on: tvOn, tvSinceEpoch } = sample.context ?? {};
        const roomAt = room !== session.suppliedRoom ? frameTime(session, sample, sample.roomSinceEpoch, session.roomUnknownAt) : undefined;
        const tvAt = tvOn !== session.suppliedPower ? frameTime(session, sample, tvSinceEpoch, session.powerUnknownAt) : undefined;
        const result = await this.o.worker.analyze({ at_ms: sample.at, epoch_ms: session.origin + sample.at,
          jpeg_base64: sample.jpeg.toString("base64"), session: session.id, offset_minutes: this.o.offsetMinutes,
          ...(session.clip && { clip: session.clip }), ...(sample.camera && { camera: sample.camera }),
          room, tv_on: tvOn, room_at_ms: roomAt, tv_at_ms: tvAt });
        if (room !== undefined) session.suppliedRoom = room;
        if (tvOn !== undefined) session.suppliedPower = tvOn;
        if (room === null) session.roomUnknownAt = sample.epoch;
        if (tvOn === null) session.powerUnknownAt = sample.epoch;
        if (this.current !== session || session.error !== undefined) continue;
        const replay = session.replay;
        if (replay) {
          replay.processed++;
          replay.lastProcessed = sample.at;
        }
        if (result.text === null) continue;
        const at = result.judgment_ms ?? result.at_ms;
        const epoch = session.origin + at;
        this.heard = this.heard.filter(change => change.at_ms >= epoch - HEARD_MS);
        const speech = this.heard.filter(change => change.at_ms <= epoch)
          .map(change => `${keywordClock(change.at_ms, this.o.offsetMinutes)} ${change.text}`);
        const text = [result.text, ...speech].filter(Boolean).join("\n");
        await this.o.publish({ at_ms: at, epoch_ms: epoch, captured_ms: sample.epoch, session: session.id, source: "yolo", text });
        if (replay) {
          replay.judgments++;
          const delay = Math.round(performance.now() - sample.receivedAtMonotonic);
          replay.maxDelay = Math.max(replay.maxDelay ?? 0, delay);
        }
      } catch (e) {
        this.fail(session, e instanceof Error ? e.message : String(e));
      }
    }
  }
}

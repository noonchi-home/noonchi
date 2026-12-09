// 폰 보정 기록: 사용자가 실제 폰을 들고 영상을 찍은 자리에 서서 PC 영상의 카메라 움직임을 따라 하는 동안,
// PC가 보낸 영상 시각(ms)마다 지금 폰 눈 자세를 점으로 남겨 영상별 카메라 길(PHONE_VIDEO_DIR/<sha>.track.json)로 쓴다.
// 「여기서 시작」으로 시작 자리 변환이 정해진 뒤의 눈만 쓴다(맞춤 전 어림 눈도 받는다). 창가 고정 추정 눈은 쓰지 않는다.
// 기록 한 번(run: PC가 「시작」·막대 이동마다 새 이름)이 덮은 구간 [첫 ms, 끝 ms] 안의 예전 점은 지우고 그 기록의 점을 넣는다.
// 구간 시작(start): 좁은 방에서 구간마다 다시 설 때, 막대 시각의 구간 시작 자리(src/shared/track-segment.ts)에 지금 폰 자세를 맞추라고
// 폰 쪽에 보낸다(「여기서 시작」과 같은 변환, 받는 자리만 다르다). 그 뒤 기록은 그 점에서 이어진다.
// 걷기 격자 맞춤(walk): 파일에는 폰 눈 원래 값을 남기고(구간 시작 자리도 원래 값이라 원래 값끼리 이어진다), 길을 내줄 때(walked: 대시보드 녹화 재생 · 렌더 · 보정 화면)는
// 맞춘 점을 쓴다(src/layout/walk-snap.ts walkPoints, 실시간 눈과 같은 함수). 그래서 맞춤 전에 남긴 점도 읽을 때 맞춰진다.
// 재생 설정(replay): 녹화 재생 · 렌더가 이 길에서 자리 · 방향 중 무엇을 쓰는지 영상마다 placements.json 촬영 칸(track · walks)에 둔다.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { CameraTrack, CameraTrackPhone, CameraTrackPoint, CameraTrackRecord, CameraTrackReplay, CameraTrackStart, CameraTrackVideo, CameraTrackWalk } from "../../contract/camera-track.js";
import type { EyePose } from "../../contract/events.js";
import { segmentStart } from "../../shared/track-segment.js";

/** 이보다 오래된 폰 눈이면 그 시각을 기록하지 않는다(폰 화면이 꺼졌거나 연결이 끊김). */
export const TRACK_EYE_MAX_AGE_MS = 1000;
/** 기록 이름 길이 한도. */
export const MAX_RUN = 64;

export class CameraTrackError extends Error {}

const SHA = /^[a-f0-9]{64}$/;
const num = z.number().refine(Number.isFinite);
const PointSchema = z.object({
  ms: z.number().int().min(0), position: z.tuple([num, num]), yaw_deg: num, pitch_deg: num, height_m: num,
});
const TrackSchema = z.object({ version: z.literal(1), sha: z.string().regex(SHA), home: z.string(), points: z.array(PointSchema) });

// 영상 목록 자료(영상 폴더에 함께 둔다): sources.json(원본 이름 → 영상 sha, 제외 표시)과 placements.json(찍은 자리·방향, 원본 파일 이름으로 짝).
const SourcesSchema = z.array(z.object({ source: z.string(), ref: z.string().regex(SHA).optional(), excluded: z.string().optional() }).passthrough());
const PlacementsSchema = z.object({
  takes: z.record(z.string(), z.object({ title: z.string(), source: z.string(), position: z.tuple([num, num]), yawDeg: num }).passthrough()),
}).passthrough();

// 재생 설정(촬영 칸 track · walks). 걷기는 fromMs < toMs, fromMs 차례로 겹치지 않고, 대기 자리는 방이 있어야 한다.
const WalkSchema = z.object({
  fromMs: z.number().int().min(0), toMs: z.number().int().min(0), to: z.enum(["table", "sink", "standby"]), room: z.string().min(1).optional(),
  path: z.array(z.tuple([num,num])).min(1).optional(),
}).strict().refine((w) => w.fromMs < w.toMs && (w.to !== "standby" || !!w.room));
const ReplaySchema = z.object({
  track: z.enum(["pose", "yaw", "video"]).default("pose"),
  yawLead: z.array(z.tuple([z.number().int().nonnegative(),num])).optional(),
  walks: z.array(WalkSchema).default([]).refine((ws) => ws.every((w, i) => i === 0 || ws[i - 1]!.toMs <= w.fromMs)),
  plans: z.object({ table: z.array(z.tuple([num,num])).min(1).optional(), sink: z.array(z.tuple([num,num])).min(1).optional() }).strict().optional(),
});
const POSE: CameraTrackReplay = { use: "pose", walks: [] };

/** 파일이 없거나 모양이 틀리면 null. */
function readJsonFile<T>(path: string, schema: z.ZodType<T>): T | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 원본 경로의 파일 이름(「시나리오 2_(물컵)/일찍치움_1.MOV」 → 「일찍치움_1.MOV」). */
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** 지금 폰 눈과 받은 시각. anchored: 「여기서 시작」이나 맞춤으로 AR → 평면 변환이 있다. */
export interface TrackEye { eye: EyePose; atMs: number; anchored: boolean }

/** 지금 폰 자세를 평면 자리·방향(도)으로 맞춘다. 1초 안에 온 폰 자세가 없으면 false. */
export type TrackStartAt = (position: [number, number], yawDeg: number) => boolean;

/** 진행 중인 기록 한 번: 시작 때의 점(base), 이 기록이 덮은 구간, 이 기록의 점. */
interface Run { id: string; first: number; last: number; base: CameraTrackPoint[]; own: CameraTrackPoint[] }

export function cameraTrackPath(dir: string, sha: string): string {
  if (!SHA.test(sha)) throw new CameraTrackError("영상 sha는 16진 64자여야 합니다");
  return join(dir, `${sha}.track.json`);
}

/** 그 영상의 재생 설정: sources.json에서 sha의 원본 파일 이름 → placements.json 그 촬영 칸의 track · walks. 칸이나 설정이 없으면 pose.
 *  보정 화면 · 대시보드(CameraTrackRecorder.replay)와 녹화 모드 대기 자리 도착(src/server/home/act.ts)이 같이 쓴다. */
export function cameraTrackReplay(dir: string, sha: string): CameraTrackReplay {
  cameraTrackPath(dir, sha);
  const source = (readJsonFile(join(dir, "sources.json"), SourcesSchema) ?? []).find((s) => s.ref === sha && !s.excluded);
  if (!source) return POSE;
  const file = fileName(source.source).normalize("NFC");
  const takes = Object.values(readJsonFile(join(dir, "placements.json"), PlacementsSchema)?.takes ?? {});
  const take = takes.find((t) => fileName(t.source).normalize("NFC") === file);
  if (!take) return POSE;
  const parsed = ReplaySchema.safeParse(take);
  if (!parsed.success) throw new CameraTrackError(`placements.json 「${take.title}」 재생 설정(track · walks)이 틀렸습니다`);
  const {track,walks,yawLead,plans} = parsed.data;
  const calibrated = walks.some(w => w.path) || yawLead !== undefined;
  return {use:track,walks,...(calibrated && {start:take.position,startYaw:take.yawDeg}),...(yawLead && {yawLead}),...(plans && {plans})};
}

/** 영상 시각 걷기(촬영 칸 track video)로 찍은 녹화면 그 걷기(없으면 빈 목록), 아니면 null. 설정이 틀려도 null(실시간 도착 규칙으로 간다).
 *  녹화 모드 대기 자리 도착(src/server/home/recorded-walk.ts)이 쓴다: 카메라 자리를 영상 시각 걷기로 흉내 내는 것은 입력 쪽 갈래다. */
export function recordedWalks(dir: string, sha: string): CameraTrackWalk[] | null {
  let replay: CameraTrackReplay;
  try { replay = cameraTrackReplay(dir, sha); } catch { return null; }
  // 영상 모드: 자세 흉내
  return replay.use === "video" ? replay.walks : null;
}

/** ms 차례를 지키며 점 하나를 더한다. 같은 ms면 새 점으로 바꾼다. */
export function withPoint(points: readonly CameraTrackPoint[], point: CameraTrackPoint): CameraTrackPoint[] {
  const out = points.filter((p) => p.ms !== point.ms);
  const at = out.findIndex((p) => p.ms > point.ms);
  out.splice(at < 0 ? out.length : at, 0, point);
  return out;
}

/** 파일이 없으면 null, 깨졌으면 CameraTrackError. */
export function readCameraTrack(path: string): CameraTrack | null {
  if (!existsSync(path)) return null;
  const parsed = TrackSchema.safeParse((() => {
    try { return JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")); } catch { return null; }
  })());
  if (!parsed.success) throw new CameraTrackError(`${path}을 읽지 못했습니다`);
  return parsed.data as CameraTrack;
}

export class CameraTrackRecorder {
  private readonly tracks = new Map<string, CameraTrack>();
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly dir: string,
    private readonly home: string,
    private readonly eyeNow: () => TrackEye | null,
    private readonly nowMs: () => number = Date.now,
    private readonly startAt: TrackStartAt = () => false,
    private readonly walk: (points: readonly CameraTrackPoint[]) => CameraTrackPoint[] = (points) => [...points],
  ) {}

  /** 그 영상의 카메라 길. 없으면 null. */
  get(sha: string): CameraTrack | null {
    const path = cameraTrackPath(this.dir, sha);
    const held = this.tracks.get(sha);
    if (held) return held;
    const read = readCameraTrack(path);
    if (read) this.tracks.set(sha, read);
    return read;
  }

  /** 그 영상의 카메라 길을 걷기 격자에 맞춘 것(파일은 그대로). 없으면 null. */
  walked(sha: string): CameraTrack | null {
    const track = this.get(sha);
    return track && { ...track, points: this.walk(track.points) };
  }

  /** 그 영상의 재생 설정: sources.json에서 sha의 원본 파일 이름 → placements.json 그 촬영 칸의 track · walks. 칸이나 설정이 없으면 pose.
   *  설정이 틀리면 CameraTrackError(렌더가 다른 자리로 조용히 찍지 않게). */
  replay(sha: string): CameraTrackReplay {
    return cameraTrackReplay(this.dir, sha);
  }

  /** 영상 폴더의 영상 목록: 이름(placements 제목, 없으면 원본 파일 이름)·시작 자리·기록 점 수. 이름 차례. */
  videos(): CameraTrackVideo[] {
    const sources = readJsonFile(join(this.dir, "sources.json"), SourcesSchema) ?? [];
    const takes = Object.values(readJsonFile(join(this.dir, "placements.json"), PlacementsSchema)?.takes ?? {});
    const out: CameraTrackVideo[] = [];
    for (const s of sources) {
      if (!s.ref || s.excluded) continue;
      // macOS에서 온 sources.json은 NFD 한글, placements.json은 NFC라 둘 다 NFC로 맞춰 짝짓는다
      const file = fileName(s.source).normalize("NFC");
      const take = takes.find((t) => fileName(t.source).normalize("NFC") === file);
      out.push({
        sha: s.ref, title: take?.title ?? file.replace(/\.[^.]+$/, ""),
        start: take ? { position: [take.position[0], take.position[1]], yaw_deg: take.yawDeg } : null,
        points: this.get(s.ref)?.points.length ?? 0,
      });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, "ko"));
  }

  /** 폰 상태: 1초 안에 온 눈이 있으면 연결됨, 그 눈에 변환이 있으면 여기서 시작 완료. */
  phone(): CameraTrackPhone {
    const now = this.eyeNow();
    const connected = !!now && this.nowMs() - now.atMs <= TRACK_EYE_MAX_AGE_MS;
    return { connected, started: connected && now!.anchored };
  }

  /** 구간 시작: 영상 시각 ms의 구간 시작 자리에 지금 폰 자세를 맞춘다. 점은 남기거나 지우지 않는다. */
  start(sha: string, ms: number): CameraTrackStart {
    cameraTrackPath(this.dir, sha);
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) throw new CameraTrackError("영상 시각(ms)은 0 이상의 숫자여야 합니다");
    const video = this.videos().find((v) => v.sha === sha);
    const start = segmentStart(this.get(sha)?.points ?? [], video?.start ?? null, Math.round(ms));
    if (!start) return { started: false, start: null, reason: "no_start" };
    if (!this.startAt([start.position[0], start.position[1]], start.yaw_deg)) return { started: false, start, reason: "no_eye" };
    return { started: true, start };
  }

  /** 기록 run의 영상 시각 ms에 지금 폰 눈을 남긴다. 폰 눈을 못 쓰면 남기지 않고 까닭을 돌려준다. */
  record(sha: string, ms: number, run: string): CameraTrackRecord {
    const path = cameraTrackPath(this.dir, sha);
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) throw new CameraTrackError("영상 시각(ms)은 0 이상의 숫자여야 합니다");
    if (typeof run !== "string" || !run || run.length > MAX_RUN) throw new CameraTrackError(`기록 이름(run)은 1~${MAX_RUN}자 글이어야 합니다`);
    const track = this.get(sha) ?? { version: 1 as const, sha, home: this.home, points: [] };
    const now = this.eyeNow();
    const reason = !now ? "no_eye" : !now.anchored ? "not_started" : this.nowMs() - now.atMs > TRACK_EYE_MAX_AGE_MS ? "stale_eye" : null;
    if (reason || !now) return { recorded: false, points: track.points.length, reason: reason ?? "no_eye" };
    const at = Math.round(ms);
    const held = this.runs.get(sha);
    const r: Run = held && held.id === run ? held : { id: run, first: at, last: at, base: track.points, own: [] };
    r.first = Math.min(r.first, at);
    r.last = Math.max(r.last, at);
    const { position, yaw_deg, pitch_deg, height_m } = now.eye;
    r.own = withPoint(r.own, { ms: at, position: [position[0], position[1]], yaw_deg, pitch_deg, height_m });
    this.runs.set(sha, r);
    const kept = r.base.filter((p) => p.ms < r.first || p.ms > r.last);
    const next: CameraTrack = { ...track, points: [...kept, ...r.own].sort((a, b) => a.ms - b.ms) };
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`);
    renameSync(tmp, path);
    this.tracks.set(sha, next);
    return { recorded: true, points: next.points.length };
  }
}

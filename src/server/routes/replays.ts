import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { serveRange } from "../../shared/static.js";
import { HttpError, type RouteKit } from "./kit.js";

const takeId = z.string().regex(/^[\w-]+$/);
const take = z.object({
  id:takeId,title:z.string(),home:z.string(),film:z.string().regex(/^[a-f0-9]{64}$/),
  recomputed:z.object({
    original:takeId,version:z.number().int().positive(),day:z.number().int().positive(),
    learnedAtMs:z.number().int().nonnegative(),drinkingTimerSec:z.number().positive(),
    activeVersion:z.number().int().positive().optional(),migration:z.literal("tv_vacancy_timer").optional(),
    migrationAtMs:z.number().int().nonnegative().optional(),tvVacancyTimerSec:z.number().positive().optional(),
  }).optional(),
});
const rows = z.array(z.object({id:z.number().int()}).passthrough());
const bus = z.object({events:rows,trace:rows});

function read(dir: string, name: string): unknown {
  const file = join(dir,name);
  if (!existsSync(file)) throw new HttpError(404,"저장된 기록이 없습니다.");
  return JSON.parse(readFileSync(file,"utf8"));
}

function takes(runtime?: string) {
  const root = runtime && join(runtime,"replays");
  if (!root || !existsSync(root)) return [];
  return readdirSync(root,{withFileTypes:true}).flatMap(entry => {
    if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) return [];
    const dir = join(root,entry.name);
    if (!existsSync(join(dir,"take.json"))) return [];
    const parsed = take.safeParse(read(dir,"take.json"));
    return parsed.success && parsed.data.id === entry.name ? [{dir,meta:parsed.data}] : [];
  });
}

function getTake(runtime: string | undefined, id: string | undefined) {
  const saved = takes(runtime).find(t => t.meta.id === id);
  if (!saved) throw new HttpError(404,"저장된 재생 기록이 없습니다.");
  return saved;
}

function integer(url: URL, key: string, fallback: number) {
  const value = url.searchParams.get(key);
  if (value === null) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HttpError(400,"기록 번호를 확인하세요.");
  return Number(value);
}

export function replayRoutes({route,opts}: RouteKit) {
  route("GET",/^\/api\/replays$/,async () => ({replays:takes(opts.sceneRuntimeDir).map(t => t.meta)}));
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/manual-learning$/, async (_,url,[id]) => {
    const {dir} = getTake(opts.sceneRuntimeDir,id);
    const seq = integer(url,"seq",-1);
    return read(dir,seq === -1 ? "latest.json" : `snapshot-${seq}.json`);
  });
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/manual-learning\/bus$/, async (_,url,[id]) => {
    const {dir} = getTake(opts.sceneRuntimeDir,id);
    const data = bus.parse(read(dir,"bus.json"));
    const limit = Math.min(1000,integer(url,"limit",200));
    const after = integer(url,"afterId",0), traceAfter = integer(url,"traceAfterId",0);
    return {events:data.events.filter(r => r.id > after).slice(0,limit),trace:data.trace.filter(r => r.id > traceAfter).slice(0,limit)};
  });
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/userfsm$/,async (_,__,[id]) => read(getTake(opts.sceneRuntimeDir,id).dir,"userfsm.json"));
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/phone\/start-pose$/,async (_,__,[id]) => read(getTake(opts.sceneRuntimeDir,id).dir,"start.json"));
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/surface\/([a-f0-9]{64})$/, async (_,__,[id,sha]) => {
    const {dir,meta} = getTake(opts.sceneRuntimeDir,id);
    if (meta.film !== sha) throw new HttpError(404,"영상의 깊이 자료가 없습니다.");
    return read(dir,"surface.json");
  });
  // 그 영상의 프레임별 물체 모양(scripts/replay-detections.ts). Vision 화면이 영상 위에 그린다
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/manual-learning\/seen\/([a-f0-9]{64})$/, async (_,__,[id,sha]) => {
    const {dir,meta} = getTake(opts.sceneRuntimeDir,id);
    if (meta.film !== sha) throw new HttpError(404,"영상의 물체 인식 기록이 없습니다.");
    return read(dir,"seen.json");
  });
  // 그 영상에서 찾아 따라간 특징점(scripts/replay-points.ts). Vision 화면이 영상 위에 점으로 그린다
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/manual-learning\/points\/([a-f0-9]{64})$/, async (_,__,[id,sha]) => {
    const {dir,meta} = getTake(opts.sceneRuntimeDir,id);
    if (meta.film !== sha) throw new HttpError(404,"영상의 특징점 기록이 없습니다.");
    return read(dir,"points.json");
  });
  route("GET",/^\/api\/replays\/([\w-]+)\/api\/phone\/camera-track\/([a-f0-9]{64})$/,async (_,__,[id,sha]) => {
    const {dir,meta} = getTake(opts.sceneRuntimeDir,id);
    if (meta.film !== sha) throw new HttpError(404,"영상의 보정 기록이 없습니다.");
    return read(dir,"camera-track.json");
  });
}

export function serveReplayVideo(req: IncomingMessage,res: ServerResponse,path: string,runtime?: string) {
  const clip = /^\/api\/replays\/([\w-]+)\/api\/manual-learning\/video\/([a-f0-9]{64})\.mp4$/.exec(path);
  if (!clip) return false;
  const saved = takes(runtime).find(t => t.meta.id === clip[1] && t.meta.film === clip[2]);
  return !!saved && serveRange(req,res,saved.dir,"video.mp4",req.method === "HEAD");
}

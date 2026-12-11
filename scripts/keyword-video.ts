// 영상 하나를 틀어 트리거 판단용 키워드 글을 남긴다.
//   npx tsx scripts/keyword-video.ts --clip kw-water.mp4 [--start-at cup|tv|microwave|kitchen] [--every 2000] [--tail 6] [--out runtime/videos/<clip>.keywords.md]
// KEYWORD_SOURCE=yolo면 /perception/keywords의 영상 시각과 판단 글을 처리 완료까지 받는다.
// 사진 AI는 키워드 실험 모드(VLM_FACTS_ONLY=1)로 실행하고, World State에서 2초마다 판단 글을 뽑는다.
// 서버는 이 프로세스 안에서 띄운다: HUB=memory(가짜 허브라 실제 가전에 명령이 나가지 않는다), 집 한양목련, 새 임시 RUNTIME_DIR, BRAIN=1.
// 판단은 부르지 않는다: 판단 LLM 주소를 막힌 주소(OpenRouter)로 둬서 준비 안 됨으로 끝난다. 계획 AI도 열쇠를 주지 않는다.
// 실제 인식은 이 셸의 PERCEPTION_MODE와 VLM·YOLO 설정을 따른다.
// 영상은 PHONE_VIDEO_DIR(기본 runtime/videos)에서 읽는다. YOLO는 FFmpeg에서, 사진 AI는 폰 페이지에서 프레임을 받는다.
// 결과: <clip>.keywords.md(사람이 읽는 것)와 <clip>.keywords.jsonl(한 줄에 {"t": 한국 시각 ISO, "text": 키워드 글}, fsm 쪽 scripts/userfsm-replay.ts 입력 모양),
// 사진 AI 모드는 <clip>.keywords.world.jsonl도 남긴다(scripts/keyword-text-rebuild.ts 입력).
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { WebSocket } from "ws";
import { z } from "zod";
import { openBus, PHOTO_KEYWORD_PATH, photoKeywordCompletion, photoKeywordResult, type Bus, type Subscription } from "../src/bus/index.js";
import type { WorldChange, WorldView } from "../src/contract/world.js";
import { KeywordGraph } from "../src/brain/keyword/text.js";
import { VlmClient } from "../src/infer/vlm.js";
import { PHOTO_KEYWORD_FRAME_MS, keywordSource } from "../src/observe/index.js";
import { encodeFramePacket } from "../src/phone/packet.js";
import { PHONE_PROTOCOL } from "../src/phone/protocol.js";
import { videoSession } from "../src/phone/server.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { frameWidth } from "../ui/src/phone/core/pipeline.js";
import { CAMERA } from "../ui/src/phone/core/video-ar.js";
import { pitchQuat, projectionFromFov } from "../ui/src/phone/core/video-math.js";
import { withTimeout } from "./twin3d/capture-lib.js";
import { chromePath, closeChrome, devtoolsPort, launchChrome, openPage, type Chrome, type Page } from "./twin3d/cdp.js";
import { phoneUrl, sendStartPose, waitLoaded } from "./video-check.js";
import type { DemoScene } from "./demo-start.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = "mokryeon_180b";
const SIZE: [number, number] = [844, 390];
const REPLAY_LOG_PREFIX = "[photo-keywords] replay ";
const KEYWORD_TEXT_MS = 2000;
const OUTPUT_IDLE_MS = 180_000;
const runTool = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CLICK_START = `(() => { const b = document.querySelector("button[data-phone-action='start-camera']"); if (!b || b.disabled) return false; b.click(); return true; })()`;
const VIDEO = `(() => { const v = document.querySelector("video[data-phone-video]"); const r = window.__noonchiVideo ?? null;
  return { t0: r?.t0 ?? null, time: v?.currentTime ?? null, ended: v?.ended ?? false,
    support: document.querySelector("[data-support]")?.textContent ?? null }; })()`;
const videoStatus = z.object({
  t0: z.number().nullable(), time: z.number().nullable(), ended: z.boolean(), support: z.string().nullable(),
});
const durationField = z.object({ duration: z.string().optional() });
const videoInfo = z.object({
  streams: z.array(durationField.extend({ width: z.number().int().positive(), height: z.number().int().positive(),
    side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional() })),
  format: durationField.optional(),
});

function argsOf(argv: string[]) {
  const get = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const clip = get("--clip");
  if (!clip) throw new Error("쓰는 법: npx tsx scripts/keyword-video.ts --clip <영상.mp4> [--start-at cup|tv|microwave|kitchen] [--every 2000] [--tail 6] [--out <파일.md>]");
  return {
    clip, startAt: get("--start-at") as DemoScene | undefined, everyMs: Number(get("--every") ?? 2000), tailMs: Number(get("--tail") ?? 6) * 1000,
    out: get("--out") ?? join(ROOT, "runtime", "videos", `${clip.replace(/\.[^.]+$/, "")}.keywords.md`),
  };
}

/** 2초마다 남긴 한 줄: 영상 초, 시각, 판단 글, 그때 World State와 들은 말. */
export interface Row { sec: number; at: number; text: string; world?: WorldView; heard?: WorldChange[] }
const iso = (ms: number) => new Date(ms + 540 * 60_000).toISOString().replace("Z", "+09:00");

/** 사람이 읽는 md와 다시 돌리기 입력 jsonl(한 줄에 {"t": 한국 시각 ISO, "text": 키워드 글})을 쓰고 jsonl 경로를 돌려준다. */
export function writeRecords(out: string, title: string, rows: readonly Row[], tail: string[] = []): string {
  const md = [`# ${title}`, "",
    ...rows.flatMap((r, i) => (i > 0 && rows[i - 1]!.text === r.text ? [`- 영상 ${r.sec.toFixed(1)}초: 앞과 같음`] : [`## 영상 ${r.sec.toFixed(1)}초`, "```", r.text || "(빈 글)", "```"])),
    ...tail];
  writeFileSync(out, md.join("\n"));
  const jsonl = `${out.replace(/\.md$/, "")}.jsonl`;
  writeFileSync(jsonl, rows.map((r) => JSON.stringify({ t: iso(r.at), text: r.text })).join("\n") + "\n");
  return jsonl;
}

async function* decodeYoloFrames(source: string, width: number, height: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const fps = 1000 / PHOTO_KEYWORD_FRAME_MS;
  const decoder = spawn("ffmpeg", ["-nostdin", "-v", "error", "-filter_threads", "1", "-i", source, "-map", "0:v:0", "-an",
    "-vf", `fps=${fps}:start_time=0:round=up:eof_action=pass,scale=${width}:${height}`, "-threads:v", "1", "-pix_fmt", "rgb24",
    "-f", "rawvideo", "pipe:1"], { stdio: ["ignore", "pipe", "pipe"], signal, windowsHide: true });
  const exited = new Promise<number | null>((resolve) => decoder.once("close", resolve));
  let failure: Error | undefined;
  decoder.on("error", (error) => { failure = error; });
  let diagnostic = "";
  decoder.stderr.setEncoding("utf8").on("data", (text: string) => { diagnostic = (diagnostic + text).slice(-4000); });
  const pixels = Buffer.alloc(width * height * 3);
  let filled = 0;
  try {
    for await (const chunk of decoder.stdout) {
      if (!Buffer.isBuffer(chunk)) throw new Error("FFmpeg 프레임을 읽을 수 없어요");
      for (let cursor = 0; cursor < chunk.length;) {
        const size = Math.min(chunk.length - cursor, pixels.length - filled);
        chunk.copy(pixels, filled, cursor, cursor + size);
        filled += size;
        cursor += size;
        if (filled === pixels.length) {
          yield await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();
          filled = 0;
        }
      }
    }
    const code = await exited;
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0) throw new Error(`FFmpeg 영상 디코딩 실패 (${code}): ${diagnostic.trim()}`);
    if (filled) throw new Error("FFmpeg 프레임이 끝나기 전에 끊겼어요");
  } finally {
    if (decoder.exitCode === null) decoder.kill();
    await exited;
  }
}

export async function sendYoloVideoFrames({ videoDir, clip, phoneUrl, fixedCamera, signal, waitForKeywords }: {
  videoDir: string; clip: string; phoneUrl: string; fixedCamera?: boolean; signal?: AbortSignal;
  waitForKeywords?: (offsetMs: number) => Promise<void>;
}): Promise<{ durationMs: number; frames: number }> {
  const origin = new URL(phoneUrl).origin;
  const events = new URL("/phone/events", origin);
  events.protocol = events.protocol === "https:" ? "wss:" : "ws:";
  events.searchParams.set("video", clip);
  if (!videoSession(events.href, videoDir)) throw new Error(`영상 폴더에서 ${clip}을 열 수 없어요`);

  const source = resolve(videoDir, clip);
  const { stdout } = await runTool("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height,duration:stream_side_data=rotation:format=duration", "-of", "json", source], { signal });
  const info = videoInfo.parse(JSON.parse(stdout));
  const stream = info.streams[0];
  if (!stream) throw new Error(`${clip}에서 영상 스트림을 읽을 수 없어요`);
  const rotation = stream.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? 0;
  const [sourceWidth, sourceHeight] = Math.abs(rotation) % 180 === 90 ? [stream.height, stream.width] : [stream.width, stream.height];
  const width = Math.min(sourceWidth, frameWidth(null));
  const height = Math.max(1, Math.round(sourceHeight * width / sourceWidth));
  const seconds = [stream.duration, info.format?.duration].map(Number).find((value) => Number.isFinite(value) && value > 0);

  signal?.throwIfAborted();
  const socket = new WebSocket(events, { origin, handshakeTimeout: 10_000 });
  socket.on("error", () => {});
  const terminate = () => socket.terminate();
  signal?.addEventListener("abort", terminate, { once: true });
  const send = (data: string | Buffer) => new Promise<void>((resolve, reject) => {
    socket.send(data, (error) => error ? reject(error) : resolve());
  });
  try {
    await once(socket, "open");
    await send(JSON.stringify({ type: "hello", protocol: PHONE_PROTOCOL }));
    const position: [number, number, number] = [0, CAMERA.heightM, 0];
    const camera = fixedCamera ? { position, epoch: randomUUID(), orientation: pitchQuat(CAMERA.pitchDeg),
      projection: projectionFromFov(CAMERA.fovDeg, width / height) } : undefined;
    if (camera) {
      const { epoch, orientation } = camera;
      await send(JSON.stringify({ type: "reset", epoch }));
      await send(JSON.stringify({ type: "start", position, orientation, epoch, fixed: true }));
    }
    let frames = 0;
    for await (const jpeg of decodeYoloFrames(source, width, height, signal)) {
      signal?.throwIfAborted();
      const offsetMs = frames * PHOTO_KEYWORD_FRAME_MS;
      await send(encodeFramePacket({ kind: "engine", width, height, ...camera, media: { clip, offsetMs } }, jpeg));
      frames++;
      if (offsetMs > 0 && offsetMs % KEYWORD_TEXT_MS === 0) await waitForKeywords?.(offsetMs);
    }
    if (!frames) throw new Error(`${clip}에서 영상 프레임을 읽을 수 없어요`);
    const closed = once(socket, "close");
    socket.close();
    await withTimeout(closed, 10_000, "폰 영상 입력 닫기");
    const durationMs = seconds === undefined ? frames * PHOTO_KEYWORD_FRAME_MS : Math.round(seconds * 1000);
    return { durationMs, frames };
  } finally {
    signal?.removeEventListener("abort", terminate);
    terminate();
  }
}

async function readYoloRows(body: NonNullable<Response["body"]>, onSample: (offsetMs: number) => void): Promise<{ rows: Row[]; lastOffsetMs: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const rows: Row[] = [];
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`${PHOTO_KEYWORD_PATH} 연결이 complete 이벤트 전에 끊겼어요`);
      buffer += decoder.decode(chunk.value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const lines = block.split(/\r?\n/);
        const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        if (event !== "keywords" && event !== "complete") continue;
        const data: unknown = JSON.parse(lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).join("\n"));
        if (event === "complete") {
          const result = photoKeywordCompletion.parse(data);
          if (result.status === "error") throw new Error(`YOLO 키워드 처리 실패: ${result.error}`);
          return { rows, lastOffsetMs: result.at_ms };
        }
        const sample = photoKeywordResult.parse(data);
        rows.push({ sec: sample.at_ms / 1000, at: sample.epoch_ms, text: sample.text });
        onSample(sample.at_ms);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function exportYoloKeywords({ baseUrl, out, clip, play, footer }: {
  baseUrl: string; out: string; clip: string;
  play: (control: { signal: AbortSignal; waitForKeywords: (offsetMs: number) => Promise<void> }) => Promise<void>;
  footer?: (lastOffsetMs: number) => string[];
}): Promise<{ jsonl: string; count: number }> {
  const stop = new AbortController();
  const connection = setTimeout(() => stop.abort(new Error(`10초 안에 ${PHOTO_KEYWORD_PATH}에 연결되지 않았어요`)), 10_000);
  let drain: NodeJS.Timeout | undefined;
  try {
    const stream = await fetch(new URL(PHOTO_KEYWORD_PATH, baseUrl), {
      headers: { Accept: "text/event-stream" }, signal: stop.signal,
    });
    clearTimeout(connection);
    if (!stream.ok || !stream.body || !stream.headers.get("content-type")?.startsWith("text/event-stream")) {
      throw new Error(`${PHOTO_KEYWORD_PATH} 연결 실패 (HTTP ${stream.status})`);
    }
    const progress = new EventEmitter();
    let receivedThrough = -1;
    const capture = readYoloRows(stream.body, (offsetMs) => {
      receivedThrough = Math.max(receivedThrough, offsetMs);
      drain?.refresh();
      progress.emit("sample");
    });
    const waitForKeywords = async (offsetMs: number) => {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(OUTPUT_IDLE_MS)]);
      try {
        while (receivedThrough < offsetMs) await once(progress, "sample", { signal });
      } catch (error) {
        if (stop.signal.aborted) throw stop.signal.reason;
        throw new Error(`180초 안에 영상 ${offsetMs}ms의 YOLO 키워드 처리가 끝나지 않았어요`, { cause: error });
      }
    };
    const playback = Promise.resolve().then(() => play({ signal: stop.signal, waitForKeywords })).then(() => {
      if (stop.signal.aborted) return;
      drain = setTimeout(() => stop.abort(new Error(`영상 종료 뒤 180초 동안 ${PHOTO_KEYWORD_PATH} 결과 또는 complete 이벤트가 없어요`)), OUTPUT_IDLE_MS);
    });
    const [{ rows, lastOffsetMs }] = await Promise.all([capture, playback]);
    const jsonl = writeRecords(out, `${clip} 키워드 글 (YOLO)`, rows, footer?.(lastOffsetMs));
    return { jsonl, count: rows.length };
  } catch (error) {
    if (stop.signal.aborted) throw stop.signal.reason;
    stop.abort(error);
    throw error;
  } finally {
    clearTimeout(connection);
    clearTimeout(drain);
    stop.abort();
  }
}

async function startPlayback(page: Page) {
  for (const end = Date.now() + 60_000; !(await page.evaluate(CLICK_START, 10_000).catch(() => false)); await sleep(250)) {
    if (Date.now() > end) throw new Error("60초 안에 「카메라 켜기」를 누를 수 없음");
  }
  for (const end = Date.now() + 30_000;;) {
    const status = videoStatus.parse(await page.evaluate(VIDEO, 10_000));
    if (status.t0 !== null) {
      console.log("[keyword-video] 재생 시작");
      return status;
    }
    if (Date.now() > end) throw new Error(`30초 안에 영상이 시작되지 않음(지원 줄 「${status.support ?? ""}」)`);
    await sleep(250);
  }
}

async function main(): Promise<number> {
  const a = argsOf(process.argv.slice(2));
  const source = keywordSource(process.env.KEYWORD_SOURCE);
  const yolo = source === "yolo";
  const videoDir = resolve(process.env.PHONE_VIDEO_DIR ?? join(ROOT, "runtime", "videos"));
  const workerEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("PHOTO_KEYWORDS_")));
  const disabledVlm = yolo ? new VlmClient({ baseUrl: "http://127.0.0.1", model: "disabled", apiKey: "", extraBody: {} }, {
    fetchImpl: async () => { throw new Error("YOLO 키워드 저장 중 장면 VLM을 끕니다"); },
  }) : undefined;
  const runtimeDir = mkdtempSync(join(tmpdir(), "keyword-video-"));
  const logs: string[] = [];
  const started: { bus?: Bus } = {};
  let server: RunningServer | undefined;
  let sub: Subscription | undefined;
  let chrome: Chrome | null = null;
  try {
    const srv = server = await startServer({
      env: {
        HUB: "memory", PORT: "0", HOST: "127.0.0.1", HOME_ID: HOME, RUNTIME_DIR: runtimeDir, PHONE_PORT: "0", PHONE_HOST: "127.0.0.1",
        PHONE_VIDEO_DIR: videoDir, BRAIN: "1", REFLECT_AT: "off",
        NEO4J_URL: yolo ? "memory:" : undefined,
        PERCEPTION_MODE: yolo ? undefined : process.env.PERCEPTION_MODE, VLLM_API_KEY: yolo ? undefined : process.env.VLLM_API_KEY,
        VLM_BASE_URL: yolo ? undefined : process.env.VLM_BASE_URL, VLM_MODEL: yolo ? undefined : process.env.VLM_MODEL,
        VLM_API_KEY: yolo ? undefined : process.env.VLM_API_KEY, VLM_EXTRA_BODY: yolo ? undefined : process.env.VLM_EXTRA_BODY,
        VLM_TIMEOUT_MS: process.env.VLM_TIMEOUT_MS,
        BRAIN_YOLO_PATH: process.env.BRAIN_YOLO_PATH, BRAIN_YOLO_PROVIDER: process.env.BRAIN_YOLO_PROVIDER, BRAIN_YOLO_THREADS: process.env.BRAIN_YOLO_THREADS,
        BRAIN_POSE_PATH: process.env.BRAIN_POSE_PATH, BRAIN_POSE_EVERY: process.env.BRAIN_POSE_EVERY,
        YOLO_BASE_URL: process.env.YOLO_BASE_URL, YOLO_MODEL: process.env.YOLO_MODEL, YOLO_POSE_MODEL: process.env.YOLO_POSE_MODEL,
        YOLO_API_KEY: process.env.YOLO_API_KEY, YOLO_TIMEOUT_MS: process.env.YOLO_TIMEOUT_MS,
        PAM_LLM_BASE_URL: "https://openrouter.ai/api/v1", OPENAI_API_KEY: "",
        ...workerEnv,
        KEYWORD_SOURCE: source,
        KEYWORD_JUDGMENT: yolo ? "off" : undefined,
        VLM_FACTS_ONLY: yolo ? undefined : "1",
      },
      brain: disabledVlm ? { detector: null, vlm: disabledVlm } : undefined,
      log: (line) => { logs.push(line); if (logs.length > 300) logs.shift(); },
      openBus: yolo ? undefined : async (env, o) => (started.bus = await openBus(env, o)),
    });
    if (srv.hubKind !== "memory") throw new Error(`허브가 ${srv.hubKind}로 떴어요. 실제 가전에 닿을 수 있어 멈춥니다.`);
    console.log(`[keyword-video] 허브 ${srv.hubKind} · 서버 ${srv.url}`);
    const changes: WorldChange[] = [];
    if (!yolo) {
      if (!started.bus) throw new Error("/world/changes 통로를 열 수 없어요");
      sub = await started.bus.subscribe("/world/changes", "localize", async (e) => { changes.push(...e.body.changes); return "ack"; });
      sub.start();
    }
    if (a.startAt) {
      const why = await sendStartPose(srv.url, a.startAt, HOME);
      if (why) throw new Error(why);
      console.log(`[keyword-video] 시작 위치 ${a.startAt}`);
    }
    const phone = srv.phoneUrls[0];
    if (!phone) throw new Error("폰 서버 주소를 찾을 수 없어요");

    if (yolo) {
      let durationMs = 0;
      let frames = 0;
      const { jsonl, count } = await exportYoloKeywords({
        baseUrl: srv.url, out: a.out, clip: a.clip,
        play: async ({ signal, waitForKeywords }) => {
          console.log(`[keyword-video] ${a.clip} 디코딩 · ${PHOTO_KEYWORD_FRAME_MS}ms 간격`);
          ({ durationMs, frames } = await sendYoloVideoFrames({ videoDir, clip: a.clip, phoneUrl: phone,
            fixedCamera: a.startAt !== undefined, signal, waitForKeywords }));
        },
        footer: (lastOffsetMs) => {
          const videoBuckets = Math.ceil(durationMs / PHOTO_KEYWORD_FRAME_MS);
          const submittedThrough = Math.floor(lastOffsetMs / PHOTO_KEYWORD_FRAME_MS) + 1;
          const unsubmittedTail = Math.max(0, videoBuckets - submittedThrough);
          const replayLog = logs.findLast((line) => line.startsWith(REPLAY_LOG_PREFIX));
          return ["", "## 재생 처리 기록", "", `- 영상 길이 ${durationMs}ms`, `- 보낸 프레임 ${frames}장`, `- 마지막으로 받은 프레임 ${lastOffsetMs}ms`,
            `- 마지막 프레임 뒤 비어 있는 ${PHOTO_KEYWORD_FRAME_MS}ms 구간 ${unsubmittedTail}개`,
            ...(replayLog ? ["", "```json", replayLog.slice(REPLAY_LOG_PREFIX.length), "```"] : [])];
        },
      });
      console.log(`[keyword-video] 저장 ${a.out} · ${jsonl} · 키워드 ${count}개`);
      return 0;
    }

    const browser = chrome = launchChrome({ path: chromePath(), size: SIZE });
    const port = await devtoolsPort(browser);
    const page = await withTimeout(openPage(port, () => {}), 20_000, "폰 브라우저 연결");
    await withTimeout(page.send("Emulation.setDeviceMetricsOverride", { width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1, mobile: true }), 10_000, "폰 브라우저 설정");
    const url = phoneUrl(new URL(phone).origin, a.clip, []);
    await withTimeout(page.send("Page.navigate", { url }), 10_000, "폰 페이지 열기");
    await waitLoaded(page, url, { what: "폰 페이지" });
    await startPlayback(page);
    const rows: Row[] = [];
    const graph = new KeywordGraph({ offsetMinutes: 540 });
    let endedAt: number | null = null;
    while (endedAt === null || Date.now() - endedAt < a.tailMs) {
      await sleep(a.everyMs);
      const v = videoStatus.parse(await page.evaluate(VIDEO, 10_000));
      if (v.ended && endedAt === null) endedAt = Date.now();
      const w = await fetch(`${srv.url}/api/world`).then((r) => (r.ok ? (r.json() as Promise<{ world: WorldView }>) : null)).catch(() => null);
      if (!w) continue;
      const at = Date.now();
      const text = graph.text(w.world, changes, at);
      rows.push({ sec: v.time ?? -1, at, text, world: w.world, heard: changes.filter((c) => c.kind === "heard") });
      console.log(`[keyword-video] ${(v.time ?? -1).toFixed(1)}초 · ${text.split("\n").length}줄`);
    }
    const brain = await fetch(`${srv.url}/api/brain`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const jsonl = writeRecords(a.out, `${a.clip} 키워드 글 (${a.everyMs / 1000}초마다)`, rows,
      ["", "## 관찰 흐름 상태(GET /api/brain)", "```json", JSON.stringify(brain, null, 2).slice(0, 4000), "```", "", "## 서버 기록 마지막 40줄", "```", ...logs.slice(-40), "```"]);
    const world = `${a.out.replace(/\.md$/, "")}.world.jsonl`;
    writeFileSync(world, rows.map((r) => JSON.stringify({ t: iso(r.at), sec: r.sec, at: r.at, world: r.world, heard: r.heard })).join("\n") + "\n");
    console.log(`[keyword-video] 저장 ${a.out} · ${jsonl} · ${world} · 변화 ${changes.length}개`);
    return 0;
  } catch (error) {
    if (yolo) {
      const workerLogs = logs.filter((line) => line.startsWith("[photo-keywords]")).slice(-12);
      if (workerLogs.length) console.error(workerLogs.join("\n"));
    }
    throw error;
  } finally {
    await sub?.stop().catch(() => {});
    if (chrome) await closeChrome(chrome);
    await server?.close().catch(() => {});
    for (let i = 0; i < 10; i++) { try { rmSync(runtimeDir, { recursive: true, force: true }); break; } catch { await sleep(300); } }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code), (e) => { console.error((e as Error).message); process.exit(1); });
}

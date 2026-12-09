import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import sharp from "sharp";
import { z } from "zod";
import { readJsonl } from "../src/record/jsonl.js";
import { acquireFileLock } from "../src/server/lock.js";

export interface FootageFrame {
  index: number;
  ptsMs: number;
  width: number;
  height: number;
  jpeg: Buffer;
}

export interface FootageBlock {
  /** Inclusive ordinals of the new frames. Earlier frames supply overlapping context. */
  first: number;
  last: number;
  frames: FootageFrame[];
}

interface FootageOptions {
  file: string;
  output: string;
  sourceRef?: string;
  profile: string;
  batchSize?: number;
  overlap?: number;
  width?: number;
  analyze(block: FootageBlock, previousResult?: unknown): Promise<unknown>;
}

export interface FootageCoverage {
  sourceRef: string;
  mediaSha256: string;
  profile: string;
  frames: number;
  covered: number;
  blocks: number;
  complete: boolean;
}

const identitySchema = z.object({
  revision: z.literal(1), mediaSha256: z.string(), sourceRef: z.string(), profile: z.string(),
  batchSize: z.number().int().positive(), overlap: z.number().int().nonnegative(), width: z.number().int().min(2),
});
type Identity = z.infer<typeof identitySchema>;

const sourceSchema = z.object({ kind: z.literal("source"), identity: identitySchema,
  numerator: z.number().int().positive(), denominator: z.number().int().positive(), pts: z.array(z.number().int()).nonempty() });
const blockSchema = z.object({ kind: z.literal("block"), first: z.number().int().nonnegative(), last: z.number().int().nonnegative(),
  result: z.unknown(), complete: z.boolean() });
type Source = z.infer<typeof sourceSchema>;
type SavedBlock = z.infer<typeof blockSchema>;

export function footageCheckpointPath(output: string): string {
  const path = join(output, "footage.jsonl");
  if (!existsSync(path)) {
    const legacy = join(output, "footage.sqlite");
    if (existsSync(legacy)) throw new Error(`Convert ${legacy} using scripts/import-sqlite-history.ts --footage before opening ${path}`);
  }
  return path;
}

async function* outputOf(command: string, args: string[]) {
  const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let stderr = "";
  proc.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const finished = new Promise<Error | undefined>(resolve => {
    proc.once("error", resolve);
    proc.once("close", code => resolve(code === 0 ? undefined : new Error(command + " exited " + code + ": " + stderr)));
  });
  try {
    for await (const chunk of proc.stdout) yield chunk as Buffer;
    const error = await finished;
    if (error) throw error;
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await finished;
  }
}

// Store integer presentation ticks. Floating point seconds and nominal FPS cannot distinguish every VFR input.
async function indexFrames(file: string, identity: Identity): Promise<Source> {
  const ticks: number[] = [];
  let previous = -Infinity;
  let numerator = 0, denominator = 0;
  const input = Readable.from(outputOf("ffprobe", [
    "-v", "error", "-threads", "1", "-select_streams", "v:0", "-show_frames", "-show_streams",
    "-show_entries", "frame=best_effort_timestamp:stream=time_base,nb_frames", "-of", "compact", file,
  ]));
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const parts = line.split("|");
      const fields = new Map(parts.slice(1).map(field => field.split("=", 2) as [string,string]));
      if (parts[0] === "frame") {
        const raw = fields.get("best_effort_timestamp");
        if (!raw || !/^-?\d+$/.test(raw)) throw Error("A decoded frame has no presentation timestamp");
        const pts = Number(raw);
        if (!Number.isSafeInteger(pts) || pts < previous) throw Error("Unordered or unsafe frame timestamp: " + raw);
        ticks.push(pts);
        previous = pts;
      } else if (parts[0] === "stream") {
        const fraction = fields.get("time_base")?.split("/").map(Number);
        if (fraction?.length !== 2 || !fraction.every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Missing video time base");
        [numerator, denominator] = fraction;
        const count = fields.get("nb_frames");
        if (count && count !== "N/A" && Number(count) !== ticks.length) throw Error("Decoded frame count differs from the stream header");
      }
    }
    if (!ticks.length || !denominator) throw Error("No indexed video stream");
    return sourceSchema.parse({kind:"source", identity, numerator, denominator, pts:ticks});
  } finally {
    lines.close();
    input.destroy();
  }
}

async function* decode(file: string, width: number, start: number) {
  const scale = "scale=w='min(iw," + width + ")':h='max(2,round(ow/dar/2)*2)',setsar=1";
  const filter = start ? "select='gte(n," + start + ")'," + scale : scale;
  let buffer = Buffer.alloc(0);
  let length = 0;
  for await (const chunk of outputOf("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-xerror", "-threads", "1", "-filter_threads", "1", "-i", file, "-map", "0:v:0",
    "-vf", filter, "-fps_mode", "passthrough", "-threads", "1", "-c:v", "mjpeg", "-q:v", "3", "-f", "mpjpeg", "pipe:1",
  ])) {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (!length) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) {
          if (buffer.length > 4096) throw Error("Invalid multipart video header");
          break;
        }
        const match = /^Content-length:\s*(\d+)\s*$/im.exec(buffer.toString("ascii", 0, end));
        length = Number(match?.[1]);
        if (!Number.isSafeInteger(length) || length < 4 || length > 64 * 1024 * 1024) throw Error("Invalid JPEG packet length");
        buffer = buffer.subarray(end + 4);
      }
      if (buffer.length < length) break;
      const jpeg = buffer.subarray(0, length);
      buffer = buffer.subarray(length);
      length = 0;
      yield jpeg;
    }
  }
  if (length || (buffer.length && !/^\s*--ffmpeg(?:--)?\s*$/.test(buffer.toString("ascii")))) throw Error("Incomplete multipart stream");
}

function loadCheckpoint(path: string) {
  const { rows, bytes, size } = readJsonl(path);
  const [head, ...lines] = rows;
  const source = head === undefined ? undefined : sourceSchema.parse(head);
  const blocks = lines.map(line => blockSchema.parse(line));
  if (source && source.pts.some((tick, index) => index > 0 && tick < source.pts[index - 1])) {
    throw Error("Unordered frame timestamps in the footage checkpoint");
  }
  for (const [index, block] of blocks.entries()) {
    const frames = source?.pts.length ?? 0;
    const next = index ? blocks[index - 1].last + 1 : 0;
    if (block.first !== next || block.last < next || block.last >= frames || (block.complete && block.last !== frames - 1)) {
      throw Error("Non-contiguous footage checkpoint");
    }
  }
  return { source, blocks, bytes, size };
}

function readCheckpoint(output: string) {
  const { source, blocks } = loadCheckpoint(footageCheckpointPath(output));
  if (!source) throw Error("The video index has not committed");
  return { source, blocks };
}

function coverage(source: Source, blocks: SavedBlock[]): FootageCoverage {
  const { mediaSha256, sourceRef, profile } = source.identity;
  const last = blocks.at(-1);
  return { mediaSha256, sourceRef, profile, frames:source.pts.length,
    blocks:blocks.length, covered:(last?.last ?? -1) + 1, complete:last?.complete ?? false };
}

export function readFootageCoverage(output: string): FootageCoverage {
  const { source, blocks } = readCheckpoint(output);
  return coverage(source, blocks);
}

export function readFootageSettings(output: string): Pick<Identity, "batchSize" | "overlap" | "width"> {
  const { batchSize, overlap, width } = readCheckpoint(output).source.identity;
  return { batchSize, overlap, width };
}

export function* readFootageResults(output: string): Generator<{first:number; last:number; result:unknown}> {
  for (const { first, last, result } of readCheckpoint(output).blocks) yield { first, last, result };
}

function toMs(source: Source, tick: number): number {
  return tick * source.numerator * 1000 / source.denominator;
}

export function* readFootageTimeline(output: string): Generator<{index:number; ptsMs:number}> {
  const { source } = readCheckpoint(output);
  for (const [index, tick] of source.pts.entries()) yield { index, ptsMs:toMs(source, tick) };
}

function resultJson(result: unknown) {
  if (!result || typeof result !== "object" || !Object.keys(result).length) throw Error("No analysis result for this block");
  const json = JSON.stringify(result, (_key, value: unknown) => {
    if (value === undefined || typeof value === "function" || typeof value === "symbol" ||
        (typeof value === "number" && !Number.isFinite(value))) throw Error("Invalid JSON value in the analysis result");
    return value;
  });
  if (!json || json === "{}" || json === "[]") throw Error("Empty analysis result");
  return json;
}

async function processFile(checkpoint: string, options: FootageOptions, sameFile: () => void) {
  const {file, batchSize=12, overlap=2, width=480} = options;
  if (!options.profile.trim() || ![batchSize,overlap,width].every(Number.isSafeInteger) ||
      batchSize < 1 || overlap < 0 || width < 2) throw Error("Invalid footage analysis profile");
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  const mediaSha256 = hash.digest("hex");
  sameFile();
  const identity: Identity = {revision:1, mediaSha256, sourceRef:options.sourceRef ?? mediaSha256, profile:options.profile, batchSize, overlap, width};
  const { source: existing, blocks, bytes, size } = existsSync(checkpoint) ? loadCheckpoint(checkpoint) :
    { source:undefined, blocks:[], bytes:0, size:0 };
  if (existing && JSON.stringify(existing.identity) !== JSON.stringify(identity)) throw Error("Footage source or analysis profile differs from the checkpoint");
  if (size !== bytes) truncateSync(checkpoint, bytes);
  const source = existing ?? await indexFrames(file, identity);
  if (!existing) {
    sameFile();
    appendFileSync(checkpoint, JSON.stringify(source) + "\n", { flush:true });
  }
  const state = coverage(source, blocks);
  if (state.complete) return state;
  if (state.covered === state.frames) throw Error("Missing completion marker in the footage checkpoint");
  let previous:unknown = blocks.at(-1)?.result;
  let first = state.covered;
  let index = Math.max(0, first-overlap);
  let frames: FootageFrame[] = [];
  const commitBlock = async (final: boolean) => {
    const last = index - 1;
    sameFile();
    const result = await options.analyze({first,last,frames}, previous);
    const block: SavedBlock = { kind:"block", first, last, result:JSON.parse(resultJson(result)), complete:final };
    sameFile();
    appendFileSync(checkpoint, JSON.stringify(block) + "\n", { flush:true });
    blocks.push(block);
    previous = block.result;
    first = index;
    frames = overlap ? frames.slice(-overlap) : [];
  };
  for await (const jpeg of decode(file, width, index)) {
    const stamp = source.pts[index];
    if (stamp === undefined) throw Error("Decoder emitted more frames than indexed");
    const sizes = await sharp(jpeg).metadata();
    const ptsMs = toMs(source, stamp);
    frames.push({index:index++, ptsMs, width:sizes.width, height:sizes.height, jpeg});
    if (index-first === batchSize && index < state.frames) await commitBlock(false);
  }
  if (index !== state.frames || first >= index) throw Error("Decoder did not reach the last indexed frame");
  await commitBlock(true);
  return coverage(source, blocks);
}

export async function runFootageBatches(options: FootageOptions): Promise<FootageCoverage> {
  mkdirSync(options.output, { recursive:true });
  const owner = acquireFileLock(join(options.output, "writer.lock"));
  try {
    const before = statSync(options.file, {bigint:true});
    return await processFile(footageCheckpointPath(options.output), options, () => {
      const now = statSync(options.file, {bigint:true});
      if (now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs) {
        throw Error("Input footage changed while processing");
      }
    });
  } finally { owner.release(); }
}

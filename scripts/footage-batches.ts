import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";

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

interface Identity {
  revision: number;
  mediaSha256: string;
  sourceRef: string;
  profile: string;
  batchSize: number;
  overlap: number;
  width: number;
}

const databaseFile = (output: string) => join(output, "footage.sqlite");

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
async function indexFrames(file: string, db: DatabaseSync, identity: Identity) {
  const put = db.prepare("INSERT INTO frames(frame_index,pts) VALUES(?,?)");
  let index = 0, previous = -Infinity;
  let numerator = 0, denominator = 0;
  const input = Readable.from(outputOf("ffprobe", [
    "-v", "error", "-threads", "1", "-select_streams", "v:0", "-show_frames", "-show_streams",
    "-show_entries", "frame=best_effort_timestamp:stream=time_base,nb_frames", "-of", "compact", file,
  ]));
  const lines = createInterface({ input, crlfDelay: Infinity });
  db.exec("BEGIN IMMEDIATE");
  try {
    for await (const line of lines) {
      const parts = line.split("|");
      const fields = new Map(parts.slice(1).map(field => field.split("=", 2) as [string,string]));
      if (parts[0] === "frame") {
        const raw = fields.get("best_effort_timestamp");
        if (!raw || !/^-?\d+$/.test(raw)) throw Error("A decoded frame has no presentation timestamp");
        const pts = Number(raw);
        if (!Number.isSafeInteger(pts) || pts < previous) throw Error("Unordered or unsafe frame timestamp: " + raw);
        put.run(index++, pts);
        previous = pts;
      } else if (parts[0] === "stream") {
        const fraction = fields.get("time_base")?.split("/").map(Number);
        if (fraction?.length !== 2 || !fraction.every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Missing video time base");
        [numerator, denominator] = fraction;
        const count = fields.get("nb_frames");
        if (count && count !== "N/A" && Number(count) !== index) throw Error("Decoded frame count differs from the stream header");
      }
    }
    if (!index || !denominator) throw Error("No indexed video stream");
    db.prepare("INSERT INTO source VALUES (1, ?, ?, ?, ?, 0)").run(JSON.stringify(identity), numerator, denominator, index);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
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

function coverage(db: DatabaseSync): FootageCoverage {
  const src = db.prepare("SELECT identity,total,complete FROM source WHERE id=1").get();
  if (!src) throw Error("The video index has not committed");
  const id: Identity = JSON.parse(String(src.identity));
  const row = db.prepare(`
    WITH ordered AS (
      SELECT first, last, LAG(last, 1, -1) OVER (ORDER BY first) AS previous FROM blocks
    )
    SELECT COUNT(*) AS blocks, COALESCE(MAX(last) + 1, 0) AS covered,
           COUNT(*) FILTER (WHERE first <> previous + 1) AS gaps
    FROM ordered
  `).get()!;
  if (row.gaps || Number(row.covered) > Number(src.total) || (src.complete && src.total !== row.covered)) {
    throw Error("Non-contiguous footage checkpoint");
  }
  return { mediaSha256:id.mediaSha256, sourceRef:id.sourceRef, profile:id.profile, frames:Number(src.total),
    blocks:Number(row.blocks), covered:Number(row.covered), complete:src.complete === 1 };
}

export function readFootageCoverage(output: string) {
  const db = new DatabaseSync(databaseFile(output), { readOnly:true });
  try { return coverage(db); } finally { db.close(); }
}

export function readFootageSettings(output: string): Pick<Identity, "batchSize" | "overlap" | "width"> {
  const db = new DatabaseSync(databaseFile(output), { readOnly: true });
  try {
    const row = db.prepare("SELECT identity FROM source WHERE id=1").get();
    if (!row) throw Error("The video index has not committed");
    const { batchSize, overlap, width }: Identity = JSON.parse(String(row.identity));
    return { batchSize, overlap, width };
  } finally { db.close(); }
}

export function* readFootageResults(output: string): Generator<{first:number; last:number; result:unknown}> {
  const db = new DatabaseSync(databaseFile(output), { readOnly:true });
  try {
    db.exec("BEGIN");
    const nextBlock = db.prepare("SELECT first,last,result FROM blocks WHERE first >= ? ORDER BY first LIMIT 1");
    let next = 0;
    for (;;) {
      const row = nextBlock.get(next);
      if (!row) break;
      next = Number(row.last) + 1;
      yield { first:Number(row.first), last:Number(row.last), result:JSON.parse(String(row.result)) };
    }
  } finally { db.close(); }
}

export function* readFootageTimeline(output: string): Generator<{index:number; ptsMs:number}> {
  const db = new DatabaseSync(databaseFile(output), { readOnly:true });
  try {
    db.exec("BEGIN");
    const ratio = db.prepare("SELECT numerator,denominator FROM source WHERE id=1").get()!;
    const frameAt = db.prepare("SELECT pts FROM frames WHERE frame_index=?");
    for (let index = 0; ; index++) {
      const row = frameAt.get(index);
      if (!row) break;
      yield {index, ptsMs:Number(row.pts) * Number(ratio.numerator) * 1000 / Number(ratio.denominator)};
    }
  } finally { db.close(); }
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

async function processFile(db: DatabaseSync, options: FootageOptions, sameFile: () => void) {
  const {file, batchSize=12, overlap=2, width=480} = options;
  if (!options.profile.trim() || ![batchSize,overlap,width].every(Number.isSafeInteger) ||
      batchSize < 1 || overlap < 0 || width < 2) throw Error("Invalid footage analysis profile");
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  const mediaSha256 = hash.digest("hex");
  sameFile();
  const identity: Identity = {revision:1, mediaSha256, sourceRef:options.sourceRef ?? mediaSha256, profile:options.profile, batchSize, overlap, width};
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;" +
    "CREATE TABLE IF NOT EXISTS source(id INTEGER PRIMARY KEY CHECK(id=1),identity TEXT NOT NULL,numerator INTEGER NOT NULL,denominator INTEGER NOT NULL,total INTEGER NOT NULL,complete INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS frames(frame_index INTEGER PRIMARY KEY,pts INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS blocks(first INTEGER PRIMARY KEY,last INTEGER UNIQUE NOT NULL CHECK(last>=first),result TEXT NOT NULL CHECK(json_valid(result)));");
  const existing = db.prepare("SELECT identity FROM source WHERE id=1").get();
  if (!existing) await indexFrames(file, db, identity);
  else if (existing.identity !== JSON.stringify(identity)) throw Error("Footage source or analysis profile differs from the checkpoint");
  const state = coverage(db);
  if (state.complete) return state;
  const ratio = db.prepare("SELECT numerator,denominator FROM source WHERE id=1").get()!;
  const ptsFor = db.prepare("SELECT pts FROM frames WHERE frame_index=?");
  const save = db.prepare("INSERT INTO blocks(first,last,result) VALUES(?,?,?)");
  const prior = db.prepare("SELECT result FROM blocks ORDER BY first DESC LIMIT 1").get();
  let previous:unknown = prior ? JSON.parse(String(prior.result)) : undefined;
  let first = state.covered;
  let index = Math.max(0, first-overlap);
  let frames: FootageFrame[] = [];
  const commitBlock = async (final: boolean) => {
    const last = index - 1;
    sameFile();
    const result = await options.analyze({first,last,frames}, previous);
    const json = resultJson(result);
    sameFile();
    db.exec("BEGIN IMMEDIATE");
    try {
      save.run(first,last,json);
      if (final) db.exec("UPDATE source SET complete=1 WHERE id=1");
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    previous = JSON.parse(json);
    first = index;
    frames = overlap ? frames.slice(-overlap) : [];
  };
  for await (const jpeg of decode(file, width, index)) {
    const stamp = ptsFor.get(index);
    if (!stamp) throw Error("Decoder emitted more frames than indexed");
    const sizes = await sharp(jpeg).metadata();
    const ptsMs = Number(stamp.pts) * Number(ratio.numerator) * 1000 / Number(ratio.denominator);
    frames.push({index:index++, ptsMs, width:sizes.width, height:sizes.height, jpeg});
    if (index-first === batchSize && index < state.frames) await commitBlock(false);
  }
  if (index !== state.frames || first >= index) throw Error("Decoder did not reach the last indexed frame");
  await commitBlock(true);
  return coverage(db);
}

export async function runFootageBatches(options: FootageOptions): Promise<FootageCoverage> {
  mkdirSync(options.output, { recursive:true });
  // A transaction on its own database gives a single writer across API waits and releases on process death.
  const owner = new DatabaseSync(join(options.output, "writer.sqlite"));
  try {
    owner.exec("BEGIN IMMEDIATE");
    const before = statSync(options.file, {bigint:true});
    const db = new DatabaseSync(databaseFile(options.output));
    try {
      return await processFile(db, options, () => {
        const now = statSync(options.file, {bigint:true});
        if (now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs) {
          throw Error("Input footage changed while processing");
        }
      });
    } finally { db.close(); }
  } finally { owner.close(); }
}

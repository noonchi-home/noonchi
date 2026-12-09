import { appendFileSync, closeSync, existsSync, openSync, realpathSync, statSync, truncateSync } from "node:fs";
import { extname } from "node:path";
import { z } from "zod";
import { TOPICS, decode, msgId, type Envelope, type TopicName } from "../bus/index.js";
import { acquireFileLock } from "../shared/file-lock.js";
import { readJsonl } from "./jsonl.js";

function isTopic(value: unknown): value is TopicName {
  return typeof value === "string" && Object.hasOwn(TOPICS, value);
}

const saved = z.object({
  arrival: z.number().int().positive(), arrival_ms: z.number(), stamp: z.number(),
  topic: z.custom<TopicName>(isTopic), msg: z.string(), raw: z.string(),
});
type Saved = z.infer<typeof saved>;

export class Bag {
  #rows: Saved[] = [];
  #ids = new Set<string>();
  #size = -1;
  #bytes = 0;
  #closed = false;

  private constructor(private readonly path?: string) { this.#refresh(); }

  static open(path: string): Bag {
    if (path === ":memory:") return new Bag();
    if (extname(path) === ".jsonl" && !existsSync(path)) {
      const legacy = path.replace(/\.jsonl$/, ".sqlite");
      if (existsSync(legacy)) throw new Error(`Convert ${legacy} using scripts/import-sqlite-history.ts --bag before opening ${path}`);
    }
    closeSync(openSync(path, "a"));
    return new Bag(realpathSync.native(path));
  }

  #refresh(): void {
    if (this.#closed) throw new Error("Recording bag is closed");
    if (!this.path || (this.#bytes === this.#size && statSync(this.path).size === this.#size)) return;
    const { rows, size, bytes } = readJsonl(this.path);
    const records = rows.map((row) => saved.parse(row));
    for (const [index, row] of records.entries()) {
      if (index && records[index - 1].arrival >= row.arrival) throw new Error(`Recording rows are out of order: ${this.path}`);
    }
    this.#rows = records;
    this.#ids = new Set(records.map(({ topic, msg }) => `${topic}\0${msg}`));
    this.#size = size;
    this.#bytes = bytes;
  }

  write(e: Envelope<TopicName>, arrivalMs: number): void {
    const lock = this.path ? acquireFileLock(`${this.path}.lock`) : undefined;
    try {
      this.#refresh();
      const msg = msgId(e.header);
      const id = `${e.topic}\0${msg}`;
      if (this.#ids.has(id)) return;
      const spec = TOPICS[e.topic];
      const body = "photo" in spec ? Object.fromEntries(Object.entries(e.body).filter(([key]) => key !== spec.photo)) : e.body;
      const row = saved.parse({ arrival: (this.#rows.at(-1)?.arrival ?? 0) + 1, arrival_ms: arrivalMs,
        stamp: e.header.stamp, topic: e.topic, msg, raw: JSON.stringify({ key: e.key, header: e.header, body }) });
      if (this.path) {
        if (this.#size !== this.#bytes) truncateSync(this.path, this.#bytes);
        const line = JSON.stringify(row) + "\n";
        this.#size = -1;
        appendFileSync(this.path, line, { flush: true });
        this.#bytes += Buffer.byteLength(line);
        this.#size = this.#bytes;
      }
      this.#ids.add(id);
      this.#rows.push(row);
    } finally { lock?.release(); }
  }

  /** from ≤ 도착 시각 < to, 도착 차례로. 사진 토픽은 돌려주지 않는다(되살릴 사진이 없다). */
  range(from: number, to: number, o: { topics?: readonly TopicName[] } = {}): { e: Envelope<TopicName>; arrivalMs: number }[] {
    this.#refresh();
    return this.#rows
      .filter(({ arrival_ms, topic }) => arrival_ms >= from && arrival_ms < to && !("photo" in TOPICS[topic]) && (!o.topics || o.topics.includes(topic)))
      .map(({ arrival_ms, topic, raw }) => ({ e: decode(topic, raw), arrivalMs: arrival_ms }));
  }

  close(): void { this.#closed = true; }
}

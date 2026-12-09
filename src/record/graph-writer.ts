// graph-writer.ts — GraphWriter: 서버의 기록 쓰기를 모아 Neo4j에 커밋한 뒤에 메모리 기록에 적용하고 결과를 주는 객체.
// 한 차례(이벤트 루프 한 바퀴)에 부른 쓰기를 묶어(최대 maxBatch건) 차례로 처리한다:
//   일 표(writeBatch)를 메모리 표에 돌려 바뀐 줄을 모음(capture: 표는 그대로) → Neo4j 트랜잭션 하나로 저장 → 성공하면 표에 적용하고 일마다 Promise를 푼다.
// 그래서 Promise가 풀리기 전에는 아무도 그 줄을 못 보고, 풀린 뒤에는 읽기 쪽(HistoryDb.readOnly)이 바로 본다.
// Neo4j 저장이 실패하면 그 묶음 전부 실패다(기록 노드는 ack하지 않아 버스가 다시 준다). 연속 maxFails번(기본 3) 실패하면 writable()이 false다.
import { removeQueuedPhotoFiles, savedChanges, type HistoryDb } from "../brain/index.js";
import { runOp, writeBatch, writerOps, type HistoryWriter, type WriteArgs, type WriteCtx, type WriteOp, type WriteResult, type WriterStats } from "./writer.js";

export interface GraphWriterOptions {
  log?: (line: string) => void;
  /** 한 묶음 최대 건수(기본 64). */
  maxBatch?: number;
  /** 연속으로 실패하면 더 쓰지 않는 수(기본 3). */
  maxFails?: number;
}

type Job = { id: number; op: WriteOp; run: () => () => void; reject: (e: Error) => void };
const CLOSED = "기록 DB 쓰기를 닫았어요";
const DEAD = "기록 저장소(Neo4j)에 연속으로 쓰지 못해 기록 쓰기를 멈췄어요";
const errorOf = (e: unknown): Error => e instanceof Error ? e : new Error(String(e));

export class GraphWriter {
  readonly #db: HistoryDb;
  readonly #persister: NonNullable<HistoryDb["persister"]>;
  readonly #ctx: WriteCtx;
  readonly #o: Required<Pick<GraphWriterOptions, "maxBatch" | "maxFails">> & GraphWriterOptions;
  readonly #stats: WriterStats = { commits: 0, batches: 0, jobs: 0 };
  #queue: Job[] = [];
  #seq = 0;
  #scheduled = false;
  #running = false;
  #fails = 0;
  #dead = false;
  #closing: Promise<void> | null = null;
  readonly #inflight = new Set<Promise<void>>();

  private constructor(db: HistoryDb, o: GraphWriterOptions) {
    if (!db.persister) throw new Error("GraphWriter는 저장소에서 불러온 기록 DB(HistoryDb.load)에만 쓴다");
    if (db.tables.readOnly) throw new Error("GraphWriter에 읽기 전용 기록 DB를 줬어요");
    const { maxBatch = 64, maxFails = 3, log } = o;
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1) throw new Error("maxBatch는 양의 정수여야 합니다");
    if (!Number.isSafeInteger(maxFails) || maxFails < 1) throw new Error("maxFails는 양의 정수여야 합니다");
    this.#db = db;
    this.#persister = db.persister;
    this.#ctx = { db, sessions: new Map() };
    this.#o = { maxBatch, maxFails, log };
  }

  static open(db: HistoryDb, o: GraphWriterOptions = {}): GraphWriter {
    return new GraphWriter(db, o);
  }

  /** HistoryWriter(쓰기 일 이름마다 함수 + flush·stats·writable·close)로 내보낸다. */
  api(): HistoryWriter {
    return {
      ...writerOps((op, args) => this.call(op, args)),
      flush: () => this.flush(),
      stats: async () => ({ ...this.#stats }),
      writable: () => this.writable(),
      close: () => this.close(),
    };
  }

  writable(): boolean { return !this.#dead && !this.#closing; }

  call<K extends WriteOp>(op: K, args: WriteArgs<K>): Promise<WriteResult<K>> {
    if (this.#closing) return Promise.reject(new Error(CLOSED));
    if (this.#dead) return Promise.reject(new Error(DEAD));
    // 넘긴 값은 부른 때의 복사본으로 쓴다.
    const p = new Promise<WriteResult<K>>((resolve, reject) => {
      const copy = structuredClone(args);
      this.#queue.push({
        id: ++this.#seq,
        op,
        reject,
        run: () => {
          const value = runOp(this.#ctx, op, copy);
          return () => resolve(value);
        },
      });
    });
    const tracked = p.then(() => {}, () => {}).finally(() => this.#inflight.delete(tracked));
    this.#inflight.add(tracked);
    if (this.#queue.length >= this.#o.maxBatch) this.#kick();
    else if (!this.#scheduled) {
      this.#scheduled = true;
      setImmediate(() => { this.#scheduled = false; this.#kick(); });
    }
    return p;
  }

  #kick(): void {
    if (this.#running || !this.#queue.length) return;
    this.#running = true;
    void this.#drain();
  }

  async #drain(): Promise<void> {
    try {
      while (this.#queue.length) {
        const jobs = this.#queue.splice(0, this.#o.maxBatch);
        try {
          await this.#runBatch(jobs);
        } catch (e) {
          const error = errorOf(e);
          for (const job of jobs) job.reject(error);
        }
      }
    } finally {
      this.#running = false;
    }
  }

  async #runBatch(jobs: Job[]): Promise<void> {
    this.#stats.batches++;
    this.#stats.jobs += jobs.length;
    const db = this.#db;
    const { value, changes } = db.tables.capture(() => writeBatch(db, jobs, (job) => job.run()));
    const saved = savedChanges(changes);
    if (saved.length) {
      try {
        await this.#persister.save(saved);
      } catch (e) {
        const error = new Error(`기록을 Neo4j에 저장하지 못했어요: ${errorOf(e).message}`);
        this.#fails++;
        for (const j of jobs) j.reject(error);
        if (this.#fails >= this.#o.maxFails) {
          this.#dead = true;
          for (const j of this.#queue.splice(0)) j.reject(new Error(DEAD));
          this.#o.log?.(`[오류] 기록 저장소(Neo4j)에 연속 ${this.#fails}번 쓰지 못했어요. 기록 DB에 쓰지 않아요.`);
        } else {
          this.#o.log?.(`[경고] ${error.message}(연속 ${this.#fails}번)`);
        }
        return;
      }
      this.#stats.commits++;
      this.#fails = 0;
    }
    db.tables.apply(changes);
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const sweeps: { resolve: () => void; reject: (e: Error) => void }[] = [];
    for (const r of value.results) {
      const job = byId.get(r.id);
      if ("error" in r) job?.reject(new Error(r.error));
      else if (job?.op === "sweep") sweeps.push({ resolve: r.value, reject: job.reject });
      else r.value();
    }
    if (!sweeps.length) return;
    try {
      await this.#finishPhotoSweep();
      for (const sweep of sweeps) sweep.resolve();
    } catch (e) {
      for (const sweep of sweeps) sweep.reject(errorOf(e));
    }
  }

  async #finishPhotoSweep(): Promise<void> {
    const db = this.#db;
    const { removed, errors } = removeQueuedPhotoFiles(db);
    if (removed.length) {
      const { changes } = db.tables.capture(() => db.confirmPhotoDeletions(removed));
      await this.#persister.save(changes);
      this.#stats.commits++;
      db.tables.apply(changes);
    }
    if (errors.length) throw errors[0];
  }

  /** 지금까지 부른 쓰기가 모두 끝날(커밋 또는 실패) 때까지 기다린다. 기다린 쓰기 수를 준다. */
  async flush(): Promise<number> {
    const waiting = [...this.#inflight];
    await Promise.all(waiting);
    return waiting.length;
  }

  /** 남은 쓰기를 커밋하고 닫는다. 그 뒤 부른 쓰기는 실패다. */
  close(): Promise<void> {
    if (!this.#closing) {
      this.#closing = this.flush().then(() => {});
      this.#kick();
    }
    return this.#closing;
  }
}

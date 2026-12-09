// 기록 쓰기(GraphWriter, src/record/graph-writer.ts)의 약속:
// Neo4j 커밋 전에는 ack하지 않고 읽기 쪽도 그 줄을 못 본다, 저장이 실패하면 버스가 다시 준다, 같은 메시지는 한 줄,
// 묶음 안 한 건 실패가 나머지를 막지 않는다, 닫을 때 남은 묶음을 커밋한다, 연속 3번 저장하지 못하면 쓰지 않는다.
// 구조: 서버의 기록 DB는 읽기 전용 보기라 거기로 쓰면 실패한다.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDb } from "../src/brain/history/db.js";
import { BusNode, MemoryBus, VirtualClock, type Deliver, type NodeName, type ReadMode, type TopicName } from "../src/bus/index.js";
import { settle } from "../src/record/replay.js";
import { CUP_FSM_MEMORY } from "../src/brain/decision.js";
import { directWriter, GraphWriter, historyRoutesVia, writeBatch, type HistoryWriter } from "../src/record/index.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { MemoryGraph } from "../src/store/graph.js";
import { failWrites } from "./helpers/fail-writes.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });

async function openWriter(maxBatch?: number, graph = new MemoryGraph()) {
  const db = await HistoryDb.load(graph, "rt");
  const logs: string[] = [];
  const writer = GraphWriter.open(db, { maxBatch, log: (l) => logs.push(l) }).api();
  cleanup.push(() => writer.close());
  return { graph, db, writer, read: db.readOnly(), logs };
}

const expiredPhotoSweep = { photoDays: 1, datasetDays: 1, nowMs: 86_400_000 };

function expiredPhoto() {
  const dir = mkdtempSync(join(tmpdir(), "history-photo-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "old.jpg");
  writeFileSync(path, "photo");
  return { photo: { id: "old", atMs: 0, path, origin: "photo" } as const, path, sidecar: join(dir, "old.json") };
}

/** 기록 노드(서버와 같은 historyRoutesVia)와 그 토픽에 보내는 실행 노드. */
async function recorderOn(writer: HistoryWriter, logs: string[], onLog: (line: string) => void = () => {}) {
  const bus = new MemoryBus({ warn: () => {} });
  const epoch = { boot: "b1", home: "h#1" };
  const recorder = new BusNode({ name: "recorder", bus, epoch, log: () => {} });
  historyRoutesVia(recorder, writer, { now: () => Date.now(), machinesOnly: true, log: (l) => { logs.push(l); onLog(l); } });
  await recorder.prepare();
  recorder.start();
  const act = new BusNode({ name: "act", bus, epoch, log: () => {} });
  cleanup.push(async () => { await act.stop(); await recorder.stop(); await bus.close(); });
  const send = (i: number) => act.publish("/act/log", { type: "execution", at_ms: 1_000 + i, plan_id: `p-${i}`, state: "running", text: `일 ${i}` });
  return { bus, recorder, send };
}

const rows = (read: HistoryDb) => read.list({ kinds: ["execution"] });

describe("기록 쓰기(GraphWriter)", () => {
  it("Neo4j 커밋이 끝나기 전에는 메시지를 ack하지 않고 읽기 쪽도 그 줄을 못 본다", async () => {
    const { graph, writer, read, logs } = await openWriter();
    const { bus, send } = await recorderOn(writer, logs);
    const gate = graph.gate();
    await send(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(bus.length("/act/log")).toBe(1);
    expect(rows(read)).toEqual([]);
    gate.open();
    await vi.waitFor(() => expect(bus.length("/act/log")).toBe(0), { timeout: 5000 });
    expect(rows(read).map((r) => r.subject)).toEqual(["p-1"]);
    expect((await graph.load("rt", "Event")).length).toBe(1);
  });

  it("저장이 실패하면 ack하지 않아 버스가 다시 주고, 다시 받은 메시지를 한 줄로 쓴다", async () => {
    const { graph, db, writer, read, logs } = await openWriter();
    graph.fail();
    let failed = 0;
    let waitingAck = -1;
    const { bus, send } = await recorderOn(writer, logs, (l) => {
      if (!l.includes("Neo4j") || failed++) return;
      waitingAck = bus.length("/act/log");
    });
    await send(1);
    await vi.waitFor(() => expect(failed).toBe(1), { timeout: 5000 });
    expect(waitingAck).toBe(1);
    expect(db.tables.size("bus_seen")).toBe(0);
    await vi.waitFor(() => expect(bus.length("/act/log")).toBe(0), { timeout: 5000 });
    expect(rows(read).map((r) => r.subject)).toEqual(["p-1"]);
    expect(db.tables.size("bus_seen")).toBe(1);
  });

  it("사진 정리는 Neo4j 저장이 실패하면 파일을 남기고 다음 정리에서 지운다", async () => {
    const { graph, writer, read } = await openWriter(1);
    const { photo, path, sidecar } = expiredPhoto();
    writeFileSync(sidecar, "{}");
    await writer.addPhoto(photo);

    const gate = graph.gate();
    graph.fail();
    const sweep = writer.sweep(expiredPhotoSweep);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const filesBeforeCommit = [existsSync(path), existsSync(sidecar)];
    const photosBeforeCommit = read.listPhotos();
    gate.open();
    await expect(sweep).rejects.toThrow(/Neo4j/);
    expect(filesBeforeCommit).toEqual([true, true]);
    expect(photosBeforeCommit).toEqual([photo]);
    expect([existsSync(path), existsSync(sidecar)]).toEqual([true, true]);
    expect((await HistoryDb.load(graph, "rt")).listPhotos()).toEqual([photo]);

    await expect(writer.sweep(expiredPhotoSweep)).resolves.toEqual({ photos: 1, dataset: 0 });
    expect([existsSync(path), existsSync(sidecar)]).toEqual([false, false]);
    expect(read.listPhotos()).toEqual([]);
    expect((await HistoryDb.load(graph, "rt")).listPhotos()).toEqual([]);
  });

  it("사진 파일을 일부만 지우면 다시 불러온 기록으로 나머지를 지운다", async () => {
    const { graph, writer } = await openWriter();
    const { photo, path, sidecar } = expiredPhoto();
    mkdirSync(sidecar);
    await writer.addPhoto(photo);

    await expect(writer.sweep(expiredPhotoSweep)).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(sidecar)).toBe(true);
    await writer.close();

    rmSync(sidecar, { recursive: true });
    writeFileSync(sidecar, "{}");
    const reopened = await openWriter(undefined, graph);
    expect(reopened.read.listPhotos()).toEqual([]);
    await reopened.writer.sweep(expiredPhotoSweep);
    expect(existsSync(sidecar)).toBe(false);
    expect(await graph.load("rt", "PhotoDeletion")).toEqual([]);
  });

  it("파일을 지운 뒤 대기열 저장이 실패하면 재시작 후 빈 경로를 확인하고 대기열을 비운다", async () => {
    const { graph, writer } = await openWriter();
    const { photo, path } = expiredPhoto();
    await writer.addPhoto(photo);
    const save = graph.save.bind(graph);
    vi.spyOn(graph, "save").mockImplementationOnce(async (scope, changes) => {
      await save(scope, changes);
      graph.fail();
    });

    await expect(writer.sweep(expiredPhotoSweep)).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
    expect(await graph.load("rt", "PhotoDeletion")).toHaveLength(1);
    await writer.close();

    const reopened = await openWriter(undefined, graph);
    await reopened.writer.sweep(expiredPhotoSweep);
    expect(reopened.read.listPhotos()).toEqual([]);
    expect(await graph.load("rt", "PhotoDeletion")).toEqual([]);
  });

  it("같은 메시지가 두 번 와도 한 줄만 쓴다", async () => {
    const { writer, read } = await openWriter();
    const e = { topic: "/act/log" as const, key: "_", header: { stamp: 1, node: "act" as const, inst: "i", seq: 1, boot: "b", home: "h#1" },
      body: { type: "execution" as const, at_ms: 1, plan_id: "p", state: "running" as const, text: "한 번" } };
    const job = { session: "s", e, now: 1, keepHeard: false, machinesOnly: true };
    expect((await Promise.all([writer.record(job), writer.record(job)])).map((r) => r.fresh)).toEqual([true, false]);
    expect((await writer.record(job)).fresh).toBe(false);
    expect(rows(read)).toHaveLength(1);
  });

  it("한 묶음 안 한 건이 실패해도 나머지는 같은 커밋(Neo4j 저장 한 번)으로 쓴다", async () => {
    const { graph, writer, read } = await openWriter();
    const before = await writer.stats();
    const saves = graph.saves;
    const good = [1, 2, 3].map((i) => writer.add("execution", i, `일 ${i}`, { subject: `p-${i}` }));
    const bad = writer.plan({} as never, 0);
    await expect(Promise.all(good)).resolves.toHaveLength(3);
    await expect(bad).rejects.toThrow();
    const after = await writer.stats();
    expect({ commits: after.commits - before.commits, batches: after.batches - before.batches, jobs: after.jobs - before.jobs }).toEqual({ commits: 1, batches: 1, jobs: 4 });
    expect(graph.saves - saves).toBe(1);
    expect(rows(read).map((r) => r.subject)).toEqual(["p-1", "p-2", "p-3"]);
  });

  it("가득 찬 묶음을 먼저 저장한 뒤 다음 묶음도 저장한다", async () => {
    const { writer, read } = await openWriter(2);
    await Promise.all([writer.add("execution", 1, "첫째"), writer.add("execution", 2, "둘째")]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await writer.add("execution", 3, "셋째");
    expect(rows(read).map((r) => r.text)).toEqual(["첫째", "둘째", "셋째"]);
  });

  it("닫을 때 아직 커밋하지 않은 쓰기를 커밋하고 닫는다. 그 뒤 쓰기는 실패다", async () => {
    const { graph, writer } = await openWriter();
    const gate = graph.gate();
    const pending = Array.from({ length: 10 }, (_, i) => writer.add("execution", i, `일 ${i}`, { subject: `p-${i}` }));
    const closing = writer.close();
    gate.open();
    await closing;
    await expect(Promise.all(pending)).resolves.toHaveLength(10);
    expect(rows(await HistoryDb.load(graph, "rt"))).toHaveLength(10);
    await expect(writer.add("execution", 99, "닫은 뒤", {})).rejects.toThrow(/닫았/);
  });

  it("저장이 실패하면 그 묶음이 실패로 돌아오고 다음 묶음은 쓴다. 연속 3번 실패하면 쓰지 않는다", async () => {
    const { graph, writer, read, logs } = await openWriter();
    graph.fail();
    await expect(writer.add("execution", 1, "실패", { subject: "lost" })).rejects.toThrow(/Neo4j/);
    await writer.add("execution", 2, "다음", { subject: "kept" });
    expect(rows(read).map((r) => r.subject)).toEqual(["kept"]);
    expect(writer.writable()).toBe(true);
    graph.fail(3);
    for (let i = 0; i < 3; i++) {
      await expect(writer.routines(i)).resolves.toEqual([]);
      await expect(writer.add("execution", 3 + i, "실패", {})).rejects.toThrow(/Neo4j/);
    }
    expect(writer.writable()).toBe(false);
    await expect(writer.add("execution", 9, "멈춘 뒤", {})).rejects.toThrow(/멈췄/);
    expect(logs.some((l) => l.includes("연속 3번"))).toBe(true);
    expect(rows(read).map((r) => r.subject)).toEqual(["kept"]);
  });

  it("한 일이 쓰다가 던지면 그 일만 실패하고(SAVEPOINT) 같은 묶음의 다른 일은 커밋한다", async () => {
    const { writer, read } = await openWriter();
    const before = writer.add("execution", 1, "앞", { subject: "a" });
    // 기록 data(BigInt)를 JSON으로 못 바꿔 던진다
    const bad = writer.add("execution", 1, "가운데", { subject: "bad", data: { big: 1n } as never });
    const after = writer.add("execution", 2, "뒤", { subject: "b" });
    await expect(Promise.all([before, after])).resolves.toHaveLength(2);
    await expect(bad).rejects.toThrow(/BigInt/);
    expect(rows(read).map((r) => r.subject)).toEqual(["a", "b"]);
  });

  it("바깥 트랜잭션이 실패하면 묶음 전부 실패로 돌려주고 아무것도 남기지 않으며, 다음 묶음을 쓴다", () => {
    const db = HistoryDb.memory();
    const allow = failWrites(db, (table) => table === "photos");
    // 둘째 일이 바깥 트랜잭션에서 던지게 한다(일 하나의 SAVEPOINT 밖)
    const failed = (() => {
      try {
        return db.tx(() => writeBatch(db, [{ id: 1 }, { id: 2 }], (job) => db.add("execution", job.id, "앞", {})) && db.tables.put("photos", "x", {}));
      } catch (e) { return e as Error; }
    })();
    expect(failed).toBeInstanceOf(Error);
    expect(rows(db)).toEqual([]);
    allow();
    const next = writeBatch(db, [{ id: 3 }], () => db.add("execution", 2, "뒤", { subject: "b" }));
    expect(next).toMatchObject({ committed: true, results: [{ id: 3 }] });
    expect(rows(db).map((r) => r.subject)).toEqual(["b"]);
  });
});

/** 재생 도우미(tests/helpers/assistance-replay.ts)처럼 배달 중인 수도 조용함에 넣는 통로. */
class CountingBus extends MemoryBus {
  delivering = 0;
  override async subscribe<N extends TopicName>(topic: N, node: NodeName, deliver: Deliver<N>, o?: { mode?: ReadMode }) {
    return super.subscribe(topic, node, async (m) => { this.delivering++; try { return await deliver(m); } finally { this.delivering--; } }, o);
  }
  override quiet(): boolean { return super.quiet() && this.delivering === 0; }
}

describe("재생 장벽과 기록 쓰기", () => {
  it("장벽은 쓰기의 then에서 이어 보낸 쓰기(도움 줄 → 습관 다시 읽기)까지 기다린다", async () => {
    const { writer } = await openWriter();
    const clock = new VirtualClock(Date.UTC(2026, 10, 22, 11));
    const bus = new CountingBus({ clock, warn: () => {} });
    const epoch = { boot: "b", home: "h#1" };
    const devices = new BusNode({ name: "devices", bus, epoch, clock, log: () => {} });
    const act = new BusNode({ name: "act", bus, epoch, clock, log: () => {} });
    cleanup.push(async () => { await devices.stop(); await act.stop(); await bus.close(); });
    let step = "없음";
    let n = 0;
    // 서버 act.ts의 도움 줄처럼: 도움 줄 쓰기 → then 습관 다시 읽기 → then 목록 바꿈
    act.on("/device/result", () => {
      const k = ++n;
      step = `도움 ${k} 보냄`;
      void writer.add("help", clock.now(), "도움", { subject: "a" }).then(() => {
        step = `습관 ${k} 보냄`;
        return writer.routines(clock.now());
      }).then(() => { step = `습관 ${k} 끝`; });
    });
    for (const x of [devices, act]) await x.prepare();
    for (const x of [devices, act]) x.start();
    const after: string[] = [];
    for (let i = 1; i <= 10; i++) {
      await devices.publish("/device/result", { command_id: `c-${i}`, status: "done" });
      await settle(bus, [devices], undefined, () => writer.flush());
      after.push(step);
    }
    expect(after).toEqual(Array.from({ length: 10 }, (_, i) => `습관 ${i + 1} 끝`));
  }, 30_000);
});

describe("서버 기록 DB 연결", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.close(); srv = undefined; });

  it("서버의 기록 DB는 읽기 전용 보기라 쓰면 실패하고, 쓰기는 HistoryWriter(GraphWriter)로 한다", async () => {
    srv = await startServer({ env: { HUB: "memory", PORT: "0", HOME_ID: "oneroom", RUNTIME_DIR: mkdtempSync(join(tmpdir(), "rt-")) }, graph: new MemoryGraph(), log: () => {} });
    expect(() => srv!.history.add("feedback", 1, "메인에서 씀")).toThrow(/readonly/i);
    expect(() => srv!.history.cupAnswers.remember("oneroom", "r", true)).toThrow(/readonly/i);
    await srv.historyWriter.add("feedback", 1, "기록 쓰기로 씀");
    expect(srv.history.list({ kinds: ["feedback"] }).map((r) => r.text)).toEqual(["기록 쓰기로 씀"]);
  });
});

describe("쓰기 일 finishDay", () => {
  it("넘김 줄을 쓰고 넘긴 날을 그날 쓸 판본(반성이 다음 날부터로 저장한 판본)에 바로 고정한다", async () => {
    const db = HistoryDb.memory();
    const w = directWriter(db);
    const press = Date.parse("2026-11-27T15:02:00+09:00");
    const v = db.saveMemory({ kind: "fsm", memory: CUP_FSM_MEMORY, day: "2026-11-27", appliesDay: "2026-11-28", source: "reflection" });
    expect(await w.finishDay({ atMs: press, from: "2026-11-27" })).toEqual({ from: "2026-11-27", to: "2026-11-28", atMs: press, version: v });
    expect(db.pinnedMemory("2026-11-28")).toBe(v);
    expect(db.dayOf(press)).toBe("2026-11-28");
  });
});

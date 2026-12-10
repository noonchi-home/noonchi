import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startUserFsmNode } from "../src/brain/userfsm/node.js";
import { BusNode, MemoryBus, PHOTO_KEYWORD_PATH, VirtualClock, photoKeywordResult } from "../src/bus/index.js";
import { PhotoKeywordWorker } from "../src/observe/photo-keyword-worker.js";
import { PhotoKeywords, keywordSource, type KeywordFrame } from "../src/observe/photo-keywords.js";
import type { FrameHeader } from "../src/phone/index.js";
import { encodeFramePacket } from "../src/phone/packet.js";
import { createPhoneServer } from "../src/phone/server.js";
import { createApp } from "../src/server/app.js";
import { PhotoKeywordEvents } from "../src/server/routes/keywords.js";
import { makeHome, ROOMS } from "./helpers/home.js";
import { openPhone } from "./helpers/ws.js";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const base = 1_000_000;
const frame = (offsetMs: number, clip = "test.mp4"): FrameHeader => ({
  kind: "engine", width: 640, height: 360, media: { clip, offsetMs },
});

it("uses video capture offsets to sample every 200 ms and drains all queued playback frames", async () => {
  const sampled: KeywordFrame[] = [];
  const emitted: unknown[] = [];
  const logs: string[] = [];
  const stream = new PhotoKeywords({
    offsetMinutes: 540, log: message => logs.push(message), complete: result => emitted.push(result), publish: async result => { emitted.push(result); },
    contextAt: () => ({ tv_on: true, tvSinceEpoch: base }),
    worker: { close: async () => {}, analyze: async request => {
      sampled.push(request);
      return { at_ms: request.at_ms, text: request.at_ms === 400 ? "actual keyword" : null };
    } },
  });
  const playback = Date.now();
  for (const offset of [50, 120, 210, 210, 315, 400, 880]) stream.onEngine(jpeg, { ...frame(offset), captured_at: base + offset, time_err_ms: 0 }, playback, 1);
  await stream.endConnection(1);
  expect(sampled.map(x => x.at_ms)).toEqual([50, 210, 400, 880]);
  expect(sampled[0]).toMatchObject({ epoch_ms: base + 50, offset_minutes: 540, jpeg_base64: jpeg.toString("base64"), tv_at_ms: 50 });
  expect(sampled[1]?.tv_at_ms).toBeUndefined();
  expect(emitted).toEqual([
    { at_ms: 400, epoch_ms: base + 400, captured_ms: base + 400, session: sampled[0]?.session, source: "yolo", text: "actual keyword" },
    { at_ms: 880, status: "ok" },
  ]);
  expect(logs).toHaveLength(1);
  const metrics = JSON.parse(logs[0]!.slice("[photo-keywords] replay ".length));
  expect(metrics).toMatchObject({ reason: "disconnect", first_offset_ms: 50, last_offset_ms: 880,
    expected_buckets: 5, observed_buckets: 4, missing_buckets: 1, processed_samples: 4, judgment_texts: 1,
    last_processed_offset_ms: 880, receive_to_publish_max_ms: expect.any(Number), unsubmitted_tail: "unknown" });
  await stream.close();
});

it("drops an outstanding result on rewind and restarts the sequence on reconnect", async () => {
  const sessions: string[] = [];
  const emitted: string[] = [];
  let finish = () => {};
  const stream = new PhotoKeywords({
    offsetMinutes: 0, log: () => {}, complete: () => {}, publish: async result => { emitted.push(result.text); },
    worker: { close: async () => {}, analyze: async request => {
      sessions.push(request.session);
      if (request.at_ms === 800) await new Promise<void>(resolve => { finish = resolve; });
      return { at_ms: request.at_ms, text: String(request.at_ms) };
    } },
  });
  stream.onEngine(jpeg, frame(800), base + 800, 1);
  stream.onEngine(jpeg, frame(1000), base + 1000, 1);
  stream.onEngine(jpeg, frame(80), base + 1100, 1);
  finish();
  await stream.endConnection(1);
  stream.onEngine(jpeg, frame(80), base + 1200, 2);
  await stream.endConnection(2);
  expect(emitted).toEqual(["80", "80"]);
  expect(new Set(sessions).size).toBe(3);
  await stream.close();
});

it("sends a worker error on SSE before the playback phone disconnects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "photo-keyword-playback-"));
  writeFileSync(join(dir, "test.mp4"), "playback source");
  const events = new PhotoKeywordEvents();
  const { hub } = makeHome();
  const app = createApp({ hub, rooms: ROOMS, log: () => {}, keywords: events });
  const completions: unknown[] = [];
  let drained: Promise<void> | undefined;
  const stream = new PhotoKeywords({ offsetMinutes: 0, log: () => {}, publish: async () => {},
    complete: result => { completions.push(result); events.complete(result); },
    worker: { close: async () => {}, analyze: async () => { throw new Error("model failed"); } },
  });
  const phone = createPhoneServer({ videoDir: dir, sync: { landmarks: [], walls: [] }, onEye: () => {}, log: () => {},
    onEngine: (image, header, _eye, _view, at, source) => stream.onEngine(image, header, at, source),
    onEngineEnd: (...source) => { drained = stream.endConnection(...source); },
  });
  try {
    const { url } = await app.listen(0);
    const response = await fetch(url + PHOTO_KEYWORD_PATH, { signal: AbortSignal.timeout(5000) });
    const reader = response.body!.getReader();
    const { port } = await phone.listen(0, "127.0.0.1");
    const socket = await openPhone(`ws://127.0.0.1:${port}/phone/events?video=test.mp4`);
    socket.send(encodeFramePacket(frame(200), jpeg));
    const error = { at_ms: 200, status: "error", error: "model failed" };
    await expect.poll(() => completions).toEqual([error]);
    expect(socket.readyState).toBe(socket.OPEN);
    let body = "";
    while (!body.includes("event: complete\n") || !body.endsWith("\n\n")) {
      const next = await reader.read();
      if (next.done) break;
      body += Buffer.from(next.value).toString("utf8");
    }
    expect(body).toContain(`event: complete\ndata: ${JSON.stringify(error)}\n\n`);
    const closed = once(socket, "close");
    socket.close();
    await closed;
    await expect.poll(() => !!drained).toBe(true);
    await drained;
    expect(completions).toEqual([error]);
    await reader.cancel();
  } finally {
    await phone.close();
    await stream.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);

it("fails an overflowing replay immediately and ignores its late rejection after a rewind", async () => {
  const completions: unknown[] = [];
  let failOldFrame = () => {};
  const stream = new PhotoKeywords({ offsetMinutes: 0, log: () => {}, publish: async () => {},
    complete: result => completions.push(result), worker: { close: async () => {}, analyze: async request => {
      if (request.at_ms === 1000) await new Promise<never>((_, reject) => { failOldFrame = () => reject(new Error("late error")); });
      return { at_ms: request.at_ms, text: null };
    } },
  });
  const large = Buffer.alloc(4 * 1024 * 1024);
  for (let at = 1000; at <= 7600; at += 200) stream.onEngine(large, frame(at), base + at, 1);
  const error = { at_ms: 7600, status: "error", error: "photo keyword worker could not keep up with video playback" };
  const beforeRewind = [...completions];
  stream.onEngine(jpeg, frame(20), base + 8000, 1);
  failOldFrame();
  await stream.endConnection(1, true);
  await stream.endConnection(1, true);
  expect(beforeRewind).toEqual([error]);
  expect(completions).toEqual([error, { at_ms: 20, status: "ok" }]);
  await stream.endConnection(2, true);
  await stream.endConnection(2, true);
  expect(completions.slice(2)).toEqual([{ at_ms: 0, status: "error", error: "video sent no engine frames" }]);
  await stream.close();
});

it("defaults to the World State judgment source and rejects a misspelled source", () => {
  expect(keywordSource(undefined)).toBe("world");
  expect(keywordSource("yolo")).toBe("yolo");
  expect(() => keywordSource("yol0")).toThrow(/KEYWORD_SOURCE/);
});

it("preserves explicit unknown room and TV context through the worker protocol", async () => {
  const context = [
    { room: "living", tv_on: false, tvSinceEpoch: base },
    {},
    { room: null, tv_on: null },
    { room: "living", tv_on: false, tvSinceEpoch: base + 550 },
  ];
  const sampled: KeywordFrame[] = [];
  const stream = new PhotoKeywords({ offsetMinutes: 0, log: () => {}, complete: () => {}, publish: async () => {},
    contextAt: at => context[(at - base) / 200] ?? {},
    worker: { close: async () => {}, analyze: async request => {
      sampled.push(request);
      return { at_ms: request.at_ms, text: null };
    } },
  });
  for (const offset of [0, 200, 400, 600]) stream.onEngine(jpeg, frame(offset), base + offset, 1);
  await stream.endConnection(1);
  expect(sampled.map(({ room, tv_on, tv_at_ms }) => [room, tv_on, tv_at_ms])).toEqual([
    ["living", false, 0], [undefined, undefined, undefined], [null, null, undefined], ["living", false, 550],
  ]);
  await stream.close();
});

it("publishes worker keyword snapshots over HTTP and sends completion after the child drains", async () => {
  const worker = new PhotoKeywordWorker({ command: process.execPath, log: () => {}, args: ["-e", `
    const lines = require('node:readline').createInterface({input: process.stdin});
    lines.on('line', line => {
      const frame = JSON.parse(line);
      const text = frame.at_ms === 251 ? '키워드: ' + frame.clip + ' ' + frame.room + '@' + frame.room_at_ms + ' ' + frame.tv_on + '@' + frame.tv_at_ms : null;
      const result = {at_ms: frame.at_ms, text, ...(text ? {judgment_ms: 200} : {})};
      process.stdout.write(JSON.stringify(result) + '\\n');
    });
  `] });
  const events = new PhotoKeywordEvents();
  const { hub } = makeHome();
  const app = createApp({ hub, rooms: ROOMS, log: () => {}, keywords: events });
  const bus = new MemoryBus(), epoch = { boot: "photo-test", home: "home" }, clock = new VirtualClock(base);
  const perception = new BusNode({ name: "perception", bus, epoch, clock, log: () => {} });
  let observation = "";
  const judge = await startUserFsmNode({ bus, epoch, clock, lang: "en", keywordSource: "yolo", offsetMinutes: 540,
    fsm: () => ({ states: [] }), lists: { states: [], triggers: [] }, log: () => {}, llm: { complete: async messages => {
      const content = messages.find(m => m.role === "user")?.content;
      observation = (typeof content === "string" ? content : content?.flatMap(p => "text" in p ? [p.text] : []).join("") ?? "");
      return '{"state":"unknown","trigger":"none"}';
    } } });
  await perception.prepare();
  for (const node of [perception, judge.mirror.node]) node.start();
  let context = { room: "kitchen", tv_on: false, tvSinceEpoch: base };
  const stream = new PhotoKeywords({ worker, offsetMinutes: 540, log: () => {},
    contextAt: () => context,
    publish: async result => { await perception.publish("/perception/keywords", result); events.keywords(result); },
    complete: result => events.complete(result),
  });
  try {
    const { url } = await app.listen(0);
    const response = await fetch(url + PHOTO_KEYWORD_PATH, { signal: AbortSignal.timeout(8000) });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    stream.onEngine(jpeg, frame(0), base, 1);
    stream.changes([
      { kind: "heard", at_ms: base + 100, subject: "person", meaningful: true, text: "사람이 말함: 「들림」" },
      { kind: "heard", at_ms: base + 230, subject: "person", meaningful: true, text: "사람이 말함: 「다음」" },
      { kind: "person_room", at_ms: base + 110, subject: "person", meaningful: true, room: "living", text: "거실로 이동" },
    ]);
    context = { room: "living", tv_on: true, tvSinceEpoch: base + 140 };
    stream.onEngine(jpeg, frame(251), base + 251, 1);
    context = { room: "bathroom", tv_on: false, tvSinceEpoch: base + 252 };
    await stream.endConnection(1);
    let output = "";
    const decoder = new TextDecoder();
    while (!output.includes("event: complete\n")) {
      const next = await reader.read();
      if (next.done) break;
      output += decoder.decode(next.value, { stream: true });
    }
    expect(output).toContain('event: keywords\ndata: {"at_ms":200,"epoch_ms":1000200,"captured_ms":1000251,');
    expect(output).toContain('"text":"키워드: test.mp4 living@110 true@140\\n09:16:40 사람이 말함: 「들림」"');
    expect(output).not.toContain("다음");
    expect(output).toContain('event: complete\ndata: {"at_ms":251,"status":"ok"}');
    const keywordData = output.match(/^event: keywords\ndata: (.+)$/m)?.[1];
    expect(keywordData).toBeTruthy();
    const { text } = photoKeywordResult.parse(JSON.parse(keywordData!));
    await expect.poll(() => observation.replace(/^\(new\) /gm, "").endsWith(text)).toBe(true);
    await reader.cancel();
  } finally {
    judge.judge.stop();
    await Promise.all([perception.stop(), judge.mirror.node.stop()]);
    await bus.close();
    await stream.close();
    await app.close();
  }
}, 10_000);

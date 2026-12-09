import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { startServer } from "../src/server/start.js";
import { PLANNER_PROMPT } from "../src/agent/planInput.js";
import { VlmClient } from "../src/infer/vlm.js";
import type { RecordingSceneSource } from "../src/observe/recorded-scenes.js";
import { ArchivedPhotoJudgments } from "./archived-photo-judgments.js";
import { startFakeOpenAI } from "./fake-openai.js";
import { ProductionSceneCache } from "./production-scene-cache.js";
import { CHROME_GPU, chromePath, closeChrome, devtoolsPort, launchChrome, openPage, type ChromeGpu } from "./twin3d/cdp.js";

const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const write = (dir: string, name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data));
const identifier = z.string().regex(/^[\w-]+$/);
const filmSha = z.string().regex(/^[a-f0-9]{64}$/);
const takeMeta = z.object({ id: identifier, title: z.string(), home: identifier, film: filmSha });
const inputs = z.object({
  sha: filmSha, durationMs: z.number().positive(), before: z.number().int(),
  cache: z.string(), registration: z.object({ file: z.string(), viewerFile: z.string().optional(), vacancyFile: z.string().optional() }),
  judgments: z.array(z.unknown()), bus: z.array(z.unknown()),
});
const learnedVersion = z.object({
  version: z.number().int(), day: z.number().int(), atMs: z.number().int(), kept: z.boolean(),
  migration: z.literal("tv_vacancy_timer").optional(),
  fsm: z.object({ states: z.array(z.object({
    id: z.string(), timerSec: z.number().positive().optional(), timerEvidence: z.string().optional(),
  })) }),
});
const archivedRows = z.object({ events: z.array(z.unknown()), trace: z.array(z.unknown()) });
const snapshot = z.object({ session: identifier, home: identifier, seq: z.number().int().nonnegative() });
const rowIds = z.object({ id: z.number().int() });

async function waitFor<T>(probe: () => Promise<T | undefined>, description: string, timeoutMs = 25_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await probe();
    if (result !== undefined) return result;
    await wait(100);
  }
  throw Error(description);
}

function seedLearned(source: string, target: string, home: string, version: number) {
  const original = new DatabaseSync(source, { readOnly: true });
  const fresh = new DatabaseSync(target);
  try {
    fresh.exec(`CREATE TABLE userfsm_versions (
      home TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(home,version)
    )`);
    const insert = fresh.prepare("INSERT INTO userfsm_versions VALUES (?,?,?)");
    const rows = original.prepare("SELECT version,body FROM userfsm_versions WHERE home=? ORDER BY version").all(home);
    const current = learnedVersion.parse(JSON.parse(String(rows.at(-1)?.body)));
    assert.equal(current.version, version, "Recorded input and learned FSM version differ");
    assert.equal(current.kept, false, "Learned FSM version was not accepted");
    assert.equal(current.fsm.states.find(s => s.id === "drinking ongoing")?.timerSec, 30, "Expected the learned 30 s variant");
    for (const row of rows) {
      assert.equal(typeof row.version, "number");
      assert.equal(typeof row.body, "string");
      insert.run(home, row.version, row.body);
    }
    return current;
  } finally {
    fresh.close();
    original.close();
  }
}

const plannerEvent = z.object({
  task: z.string(), error: z.null(), steps: z.array(z.record(z.string(), z.unknown())).min(1),
});
const plannerRequest = z.object({
  instructions: z.literal(PLANNER_PROMPT),
  input: z.tuple([z.object({ role: z.literal("user"), content: z.string() })]),
});

function archivedPlan(source: string) {
  const root = join(dirname(source), "runtime", "video-execution", "manual-sessions");
  const files = readdirSync(root).map(session => join(root, session, "noonchi.db")).filter(existsSync);
  assert.equal(files.length, 1, "Expected one original take recorder");
  const db = new DatabaseSync(files[0], { readOnly: true });
  try {
    const rows = db.prepare("SELECT id,data FROM events WHERE kind='planner' AND json_type(data,'$.error')='null'").all();
    const answers = new Map(rows.map(row => {
      const plan = plannerEvent.parse(JSON.parse(String(row.data)));
      return [plan.task, { steps: plan.steps, sourceEventId: row.id }];
    }));
    assert.equal(answers.size, rows.length, "Ambiguous recorded plans");
    return answers;
  } finally {
    db.close();
  }
}

const attentionReview = z.object({
  film: filmSha,
  frames: z.array(z.object({
    offsetMs: z.number().int().nonnegative(), jpegSha: filmSha, device: identifier, person: identifier,
  })).min(1),
});

function reviewedScenes(cache: ProductionSceneCache, reviewFile: string | undefined, film: string): RecordingSceneSource {
  if (!reviewFile) return cache;
  const review = attentionReview.parse(read(reviewFile));
  assert.equal(review.film, film, "Reviewed frames belong to another film");
  const frames = new Map(review.frames.map(frame => [frame.offsetMs, frame]));
  assert.equal(frames.size, review.frames.length, "Duplicate reviewed frames");
  return {
    has: clip => cache.has(clip),
    phoneFrames: clip => cache.phoneFrames(clip),
    match(clip, offsetMs, digest) {
      const original = cache.match(clip, offsetMs, digest);
      const reviewed = frames.get(offsetMs);
      if (!original?.graph || !reviewed || clip !== film + ".mp4" || reviewed.jpegSha !== digest) return original;
      return { ...original, reviewedTvAttention: { device: reviewed.device, person: reviewed.person } };
    },
  };
}

async function capture(options: { source: string; learnedDb: string; archive: string; videos: string; out: string; id: string; reviewFile?: string; vacancyFile?: string; gpu: ChromeGpu }) {
  const { source, learnedDb, archive, videos, out, id, reviewFile, vacancyFile, gpu } = options;
  const take = takeMeta.parse(read(join(archive, "take.json")));
  assert.notEqual(id, take.id, "Use a new id for the recomputed replay");
  const input = inputs.parse(read(source));
  assert.equal(input.sha, take.film, "The recorded inputs and replay media have different SHA references");
  const clip = take.film + ".mp4";
  const ref = "sha256:" + take.film;
  const signals = z.object({ source: z.literal(ref) }).passthrough().parse(read(join(videos, take.film + ".signals.json")));
  const replays = join(out, "replays");
  mkdirSync(replays, { recursive: true });
  const destination = join(replays, id);
  assert.ok(!existsSync(destination), "Replay id already exists");
  const runtime = mkdtempSync(join(out, id + "-execution-"));
  const exec = join(runtime, "video-execution");
  const geometry = join(exec, "homes", take.home);
  const privateVideos = join(runtime, "videos");
  mkdirSync(geometry, { recursive: true });
  mkdirSync(privateVideos);
  for (const file of ["stations.json", "phone-start.json"])
    copyFileSync(join(dirname(source), "runtime", "video-execution", "homes", take.home, file), join(geometry, file));
  for (const file of [clip, "sources.json", "placements.json", take.film + ".track.json"])
    copyFileSync(join(videos, file), join(privateVideos, file));
  const version = seedLearned(learnedDb, join(exec, "userfsm.db"), take.home, input.before);
  const scenes = new ProductionSceneCache(input.cache, { ...input.registration, home: take.home,
    ...(vacancyFile ? { vacancyFile } : {}),
  });
  scenes.begin(clip);
  const judgments = new ArchivedPhotoJudgments(ref, input.judgments, input.bus);
  const disabled = "http://127.0.0.1:1/v1";
  const recordingScenes = reviewedScenes(scenes, reviewFile, take.film);
  const plans = archivedPlan(source);
  const reusedPlans: unknown[] = [];
  const planner = await startFakeOpenAI({ respond: body => {
    const request = plannerRequest.safeParse(body);
    if (!request.success) return {};
    const task = /^\[할 일\] (.+?):/m.exec(request.data.input[0].content)?.[1];
    const plan = task && plans.get(task);
    if (!plan) return {};
    reusedPlans.push(plan.sourceEventId);
    return { calls: [{ name: "submit_plan", args: { steps: plan.steps } }] };
  } });
  const server = await startServer({
    env: {
      HOME_ID: take.home, RUNTIME_DIR: runtime, PHONE_VIDEO_DIR: privateVideos, NOONCHI_VIDEO_EXECUTION: "1",
      NOONCHI_LEARNING_SESSION: id, BRAIN: "1", ENGINE_FRAME_MS: "500", VLM_FRAME_MS: "1800", VLM_MAX_INFLIGHT: "9",
      DATASET_COLLECT: "0", REFLECT_AT: "off", VLM_BASE_URL: disabled, PAM_LLM_BASE_URL: disabled, PAM_LLM_MODEL: "archive",
      AGENT_PROVIDER: "openai", OPENAI_API_KEY: "local-archive", OPENAI_BASE_URL: planner.url + "/v1", OPENAI_MODEL: "archive",
    },
    brain: { detector: null, recordingScenes, recordingJudgments: judgments,
      vlm: new VlmClient({ baseUrl: disabled, model: "archive", apiKey: "", extraBody: {} }, {
        fetchImpl: async () => { throw Error("No VLM request is available outside the recorded scene cache"); },
      }) },
    recordedSignals: signals,
    irPorts: async () => [],
    log: line => console.log(line),
  }).catch(async error => { await planner.close(); throw error; });
  const json = async (path: string): Promise<unknown> => {
    const response = await fetch(server.url + path, { signal: AbortSignal.timeout(15_000) });
    assert.ok(response.ok, path + " failed: " + response.status);
    return response.json();
  };
  let chrome: ReturnType<typeof launchChrome> | undefined;
  try {
    const active = learnedVersion.parse(await json("/api/userfsm"));
    const hasTvTimer = active.migration === "tv_vacancy_timer";
    if (vacancyFile ?? input.registration.vacancyFile) assert.ok(hasTvTimer, "Runtime has no TV vacancy timer migration");
    assert.equal(active.version, version.version + Number(hasTvTimer), "Unexpected runtime FSM version");
    assert.equal(active.day, version.day, "Runtime FSM changed the learning day");
    assert.equal(active.fsm.states.find(s => s.id === "drinking ongoing")?.timerSec, 30, "Runtime changed the learned drinking timer");
    if (hasTvTimer) {
      const tv = active.fsm.states.find(s => s.id === "watching_tv done");
      assert.equal(tv?.timerSec, 2, "Expected a 2 s TV vacancy timer");
      assert.equal(tv.timerEvidence, "tv_viewing_area", "TV timer must use viewing-area evidence");
    }
    chrome = launchChrome({ path: chromePath(), size: [800, 540], gpu });
    const page = await openPage(await devtoolsPort(chrome), line => console.log("Phone:", line));
    const phoneUrl = new URL("/phone/", server.phoneUrls[0]);
    phoneUrl.search = new URLSearchParams({ clip, end: "stop", engineSource: "recording" }).toString();
    await page.send("Page.navigate", { url: phoneUrl.href });
    const startButton = "document.querySelector('[data-phone-action=start-camera]')";
    await waitFor(async () => await page.evaluate(`!!${startButton} && !${startButton}.disabled`, 20_000) || undefined, "Recording phone was not ready");
    await page.evaluate(startButton + ".click()", 20_000);
    console.log("Recording:", id, server.url, runtime, "learned V" + version.version, "active V" + active.version);
    const end = await waitFor(async () => {
      const v = await page.evaluate(`(() => {
        const video = document.querySelector('video[data-phone-video]');
        const run = window.__noonchiVideo;
        return run?.t0 && video && (run.ended || run.hold || video.ended)
          ? { playedMs: video.currentTime * 1000, commands: run.commands, sync: run.sync, startMs: run.t0 } : null;
      })()`, 20_000);
      return v ?? undefined;
    }, "Recorded phone did not finish", input.durationMs + 45_000);
    assert.ok(z.object({ playedMs: z.number(), commands: z.array(z.unknown()), sync: z.array(z.unknown()), startMs: z.number() }).parse(end).playedMs >= input.durationMs - 1000);
    await waitFor(async () => z.object({ vlm: z.object({ inflight: z.number() }) }).parse(await json("/api/brain")).vlm.inflight === 0 || undefined, "Recorded scene analysis did not settle");
    const coverage = scenes.coverage(clip);
    assert.ok(coverage.inOrder, `Incomplete recording packets (${coverage.received}/${coverage.expected})`);
    assert.ok(await server.settle(12_000), "Runtime did not settle");
    assert.ok(judgments.exact > 0, "No original predictor judgments matched source frames");
    const latest = snapshot.parse(await json("/api/manual-learning"));
    const status = await json("/api/userfsm");
    assert.deepEqual(learnedVersion.parse(status), active, "Runtime FSM changed during capture");
    const output = join(runtime, "take");
    mkdirSync(output);
    let afterId = 0, traceAfterId = 0;
    const events: unknown[] = [], trace: unknown[] = [];
    for (;;) {
      const data = archivedRows.parse(await json(`/api/manual-learning/bus?seq=${latest.seq}&limit=200&afterId=${afterId}&traceAfterId=${traceAfterId}`));
      events.push(...data.events);
      trace.push(...data.trace);
      if (data.events.length) afterId = rowIds.parse(data.events.at(-1)).id;
      if (data.trace.length) traceAfterId = rowIds.parse(data.trace.at(-1)).id;
      if (Math.max(data.events.length, data.trace.length) < 200) break;
    }
    assert.ok(events.length > 0 && trace.length > 0, "No computed deliveries and trace");
    write(output, "latest.json", await json("/api/manual-learning"));
    for (let seq = 0; seq <= latest.seq; seq++) write(output, `snapshot-${seq}.json`, await json("/api/manual-learning?seq=" + seq));
    write(output, "bus.json", { events, trace });
    write(output, "start.json", await json("/api/phone/start-pose"));
    write(output, "userfsm.json", status);
    write(output, "take.json", {
      ...take, id, title: take.title + " · 학습 V" + version.version + " · 컵 30초" + (hasTvTimer ? " · TV 대기 2초" : ""),
      recomputed: {
        original: take.id, version: version.version, day: version.day, learnedAtMs: version.atMs, drinkingTimerSec: 30,
        ...(hasTvTimer ? { activeVersion: active.version, migration: active.migration, migrationAtMs: active.atMs, tvVacancyTimerSec: 2 } : {}),
      },
    });
    write(output, "capture.json", {
      source, learnedDb, reviewFile, vacancyFile, end, coverage, version, reusedPlans,
      exactJudgments: judgments.exact, ruleFallbacks: judgments.fallback,
    });
    if (reviewFile) copyFileSync(reviewFile, join(output, "sofa-attention-review.json"));
    if (vacancyFile) copyFileSync(vacancyFile, join(output, "viewing-area-review.json"));
    for (const file of ["camera-track.json", "surface.json", "video.mp4"]) copyFileSync(join(archive, file), join(output, file));
    renameSync(output, destination);
    console.log("Published local replay:", destination);
  } finally {
    await Promise.allSettled([server.close(), planner.close(), ...(chrome ? [closeChrome(chrome)] : [])]);
  }
}

const { values } = parseArgs({ options: {
  source: { type: "string" }, "learned-db": { type: "string" }, archive: { type: "string" },
  videos: { type: "string" }, review: { type: "string" }, vacancy: { type: "string" }, out: { type: "string" }, id: { type: "string", default: "09-7-learned" },
  // The film page's Chrome: swiftshader (software GL, default), headless-gpu or window. Software GL can die mid-film on a PC whose GPU process is unstable.
  chrome: { type: "string", default: "swiftshader" },
} });
const path = (raw: string | undefined, name: string) => {
  assert.ok(raw, `--${name} is required`);
  return resolve(raw);
};
const id = identifier.parse(values.id);
const gpu = z.enum(CHROME_GPU as [ChromeGpu, ...ChromeGpu[]]).parse(values.chrome);
await capture({
  source: path(values.source, "source"), learnedDb: path(values["learned-db"], "learned-db"),
  archive: path(values.archive, "archive"), videos: path(values.videos, "videos"), out: path(values.out, "out"), id, reviewFile: values.review && resolve(values.review),
  vacancyFile: values.vacancy && resolve(values.vacancy), gpu,
});

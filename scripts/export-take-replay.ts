// 녹화 실행 기록(take 폴더)을 대시보드 다시 보기 폴더(<out>/replays/<id>)로 옮긴다. 어느 take든 같은 방법으로 옮긴다:
// 런타임 파일과 Neo4j 기록을 복사해 대시보드가 읽는 API 답을 받아 적는다.
//
//   npx tsx scripts/export-take-replay.ts --take <takes/04-8> --videos <영상 폴더> --out <RUNTIME_DIR> [--id 04-8] [--scope <Neo4j scope>]
//
// take 폴더: job.json(session · home · sha · take.title)과 runtime/video-execution.
// 영상 폴더: <sha>.mp4, <sha>.track.json, placements.json, sources.json.
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import dotenv from "dotenv";
import { z } from "zod";
import { HISTORY_SPECS } from "../src/brain/history/db.js";
import { MANUAL_SPECS, USER_FSM_SPECS } from "../src/brain/manual/store.js";
import { acquireServerLock, serverLockPath } from "../src/server/lock.js";
import { startServer } from "../src/server/start.js";
import { graphConfig, MemoryGraph, openGraph } from "../src/store/graph.js";
import { runtimeScope } from "../src/store/scope.js";

const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
const write = (dir: string, name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data));
const identifier = z.string().regex(/^[\w-]+$/);
const job = z.object({
  session: identifier, home: identifier, sha: z.string().regex(/^[a-f0-9]{64}$/), take: z.object({ title: z.string() }),
});
const snapshot = z.object({ session: identifier, home: identifier, seq: z.number().int().nonnegative() });
const rows = z.object({ events: z.array(z.object({ id: z.number().int() }).passthrough()), trace: z.array(z.object({ id: z.number().int() }).passthrough()) });
const track = z.object({ ok: z.literal(true), track: z.object({ sha: z.string(), points: z.array(z.unknown()) }).passthrough().nullable() }).passthrough();

async function exportTake(options: { take: string; videos: string; out: string; id: string; scope?: string }) {
  const { take, videos, out, id } = options;
  const meta = job.parse(read(join(take, "job.json")));
  const clip = meta.sha + ".mp4";
  const replays = join(out, "replays");
  const destination = join(replays, id);
  assert.ok(!existsSync(destination), "Replay id already exists: " + destination);
  mkdirSync(replays, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "noonchi-replay-"));
  try {
    const runtime = join(work, "runtime");
    const original = join(take, "runtime", "video-execution");
    assert.ok(existsSync(original), "The take has no video-execution runtime: " + original);
    const lockFile = basename(serverLockPath(original));
    const local = new MemoryGraph();
    const archiveLock = acquireServerLock(original);
    try {
      cpSync(join(take, "runtime"), runtime, { recursive: true, filter: source => {
        const name = basename(source);
        return name !== lockFile && !name.startsWith(lockFile + ".") && !name.startsWith(".noonchi-lock-");
      } });
      const source = await openGraph(graphConfig(process.env));
      try {
        const scope = options.scope ?? runtimeScope(original, meta.session);
        // The scratch server also runs photo retention. Keep the original archive's paths out of its store.
        const specs = [...HISTORY_SPECS, ...MANUAL_SPECS, ...USER_FSM_SPECS]
          .filter(({ table }) => table !== "photos" && table !== "photo_deletions");
        const groups = await Promise.all(specs.map(async ({ label }) =>
          (await source.load(scope, label)).map(row => ({ label, ...row }))));
        const rows = groups.flat();
        assert.ok(rows.some(row => row.label === "ManualEntry" && row.props.session === meta.session && row.props.home === meta.home),
          `No session ${meta.session} for home ${meta.home} in Neo4j scope ${scope}. Import legacy SQLite archives first.`);
        await local.save(runtimeScope(join(runtime, "video-execution"), meta.session), rows);
      } finally { await source.close(); }
    } finally { archiveLock.release(); }
    const privateVideos = join(work, "videos");
    mkdirSync(privateVideos);
    for (const file of [clip, "sources.json", "placements.json", meta.sha + ".track.json"])
      if (existsSync(join(videos, file))) copyFileSync(join(videos, file), join(privateVideos, file));
    assert.ok(existsSync(join(privateVideos, clip)), "Film is missing: " + join(videos, clip));
    const server = await startServer({
      env: {
        HOME_ID: meta.home, RUNTIME_DIR: runtime, PHONE_VIDEO_DIR: privateVideos, NOONCHI_VIDEO_EXECUTION: "1",
        NOONCHI_LEARNING_SESSION: meta.session, BRAIN: "0", DATASET_COLLECT: "0", REFLECT_AT: "off",
      },
      graph: local,
      irPorts: async () => [],
      log: () => {},
    });
    try {
      const json = async (path: string): Promise<unknown> => {
        const response = await fetch(server.url + path, { signal: AbortSignal.timeout(15_000) });
        assert.ok(response.ok, path + " failed: " + response.status);
        return response.json();
      };
      const latest = snapshot.parse(await json("/api/manual-learning"));
      assert.equal(latest.session, meta.session, "The archive holds another session");
      assert.equal(latest.home, meta.home, "The archive holds another home");
      const output = join(work, "take");
      mkdirSync(output);
      let afterId = 0, traceAfterId = 0;
      const events: unknown[] = [], trace: unknown[] = [];
      for (;;) {
        const page = rows.parse(await json(`/api/manual-learning/bus?seq=${latest.seq}&limit=200&afterId=${afterId}&traceAfterId=${traceAfterId}`));
        events.push(...page.events);
        trace.push(...page.trace);
        if (page.events.length) afterId = page.events.at(-1)!.id;
        if (page.trace.length) traceAfterId = page.trace.at(-1)!.id;
        if (Math.max(page.events.length, page.trace.length) < 200) break;
      }
      assert.ok(events.length > 0, "The archive has no recorded deliveries");
      const ref = "sha256:" + meta.sha;
      assert.ok(events.some(event => z.object({ recording: z.object({ ref: z.literal(ref) }) }).safeParse(event).success),
        "No recorded delivery refers to this film");
      write(output, "latest.json", await json("/api/manual-learning"));
      for (let seq = 0; seq <= latest.seq; seq++) write(output, `snapshot-${seq}.json`, await json("/api/manual-learning?seq=" + seq));
      write(output, "bus.json", { events, trace });
      write(output, "start.json", await json("/api/phone/start-pose"));
      write(output, "userfsm.json", await json("/api/userfsm"));
      write(output, "camera-track.json", track.parse(await json("/api/phone/camera-track/" + meta.sha)));
      write(output, "take.json", { id, title: meta.take.title, home: meta.home, film: meta.sha });
      copyFileSync(join(privateVideos, clip), join(output, "video.mp4"));
      renameSync(output, destination);
      console.log("Exported replay:", destination, "events", events.length, "trace", trace.length);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

dotenv.config({ quiet: true });
const { values } = parseArgs({ options: {
  take: { type: "string" }, videos: { type: "string" }, out: { type: "string" }, id: { type: "string" }, scope: { type: "string" },
} });
const path = (raw: string | undefined, name: string) => {
  assert.ok(raw, `--${name} is required`);
  return resolve(raw);
};
const take = path(values.take, "take");
await exportTake({ take, videos: path(values.videos, "videos"), out: path(values.out, "out"),
  id: identifier.parse(values.id ?? basename(take)), scope: values.scope });

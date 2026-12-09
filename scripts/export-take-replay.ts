// 녹화 실행 기록(take 폴더)을 대시보드 다시 보기 폴더(<out>/replays/<id>)로 옮긴다. 어느 take든 같은 방법으로 옮긴다:
// 그 기록의 런타임 사본으로 서버를 띄워 대시보드가 읽는 API 답을 그대로 받아 적는다(판단을 다시 하지 않는다).
//
//   npx tsx scripts/export-take-replay.ts --take <takes/04-8> --videos <영상 폴더> --out <RUNTIME_DIR> [--id 04-8]
//
// take 폴더: job.json(session · home · sha · take.title)과 runtime/video-execution(기록 DB).
// 영상 폴더: <sha>.mp4, <sha>.track.json, placements.json, sources.json.
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { startServer } from "../src/server/start.js";

const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
const write = (dir: string, name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data));
const identifier = z.string().regex(/^[\w-]+$/);
const job = z.object({
  session: identifier, home: identifier, sha: z.string().regex(/^[a-f0-9]{64}$/), take: z.object({ title: z.string() }),
});
const snapshot = z.object({ session: identifier, home: identifier, seq: z.number().int().nonnegative() });
const rows = z.object({ events: z.array(z.object({ id: z.number().int() }).passthrough()), trace: z.array(z.object({ id: z.number().int() }).passthrough()) });
const track = z.object({ ok: z.literal(true), track: z.object({ sha: z.string(), points: z.array(z.unknown()) }).passthrough().nullable() }).passthrough();

async function exportTake(options: { take: string; videos: string; out: string; id: string }) {
  const { take, videos, out, id } = options;
  const meta = job.parse(read(join(take, "job.json")));
  const clip = meta.sha + ".mp4";
  const replays = join(out, "replays");
  const destination = join(replays, id);
  assert.ok(!existsSync(destination), "Replay id already exists: " + destination);
  mkdirSync(replays, { recursive: true });
  // 서버가 DB를 열면 WAL을 쓴다: 원본 기록은 건드리지 않고 사본으로 띄운다
  const work = mkdtempSync(join(tmpdir(), "noonchi-replay-"));
  try {
    const runtime = join(work, "runtime");
    cpSync(join(take, "runtime"), runtime, { recursive: true, filter: source => basename(source) !== "server.lock.db" });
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

const { values } = parseArgs({ options: {
  take: { type: "string" }, videos: { type: "string" }, out: { type: "string" }, id: { type: "string" },
} });
const path = (raw: string | undefined, name: string) => {
  assert.ok(raw, `--${name} is required`);
  return resolve(raw);
};
const take = path(values.take, "take");
await exportTake({ take, videos: path(values.videos, "videos"), out: path(values.out, "out"), id: identifier.parse(values.id ?? basename(take)) });

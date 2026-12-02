// 폰 보정 기록 끝까지(startServer): 시작 자리 저장 → 폰 「여기서 시작」 → 폰 자세 → PC가 영상 시각을 보내면
// 그때 폰 눈이 PHONE_VIDEO_DIR/<sha>.track.json에 남고, GET으로 그 길을 내준다(없으면 track null).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type WebSocket from "ws";
import { fetchRetry } from "../src/shared/net.js";
import { startServer, type RunningServer } from "../src/server/start.js";
import { look } from "./helpers/sync-sim.js";
import { openPhone } from "./helpers/ws.js";

type Msg = Record<string, any>;
const SHA = "cd".repeat(32);
let srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const json = async (path: string, body?: unknown) => {
  const res = await fetchRetry(`${srv!.url}${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Msg };
};

/** 폰 눈이 서버에 닿을 때까지 같은 영상 시각을 다시 보낸다. */
async function recordAt(ms: number, until: (r: Msg) => boolean): Promise<Msg> {
  const end = Date.now() + 3000;
  let last: Msg = {};
  while (Date.now() < end) {
    last = (await json(`/api/phone/camera-track/${SHA}`, { ms, run: "calib-1" })).json;
    if (until(last)) return last;
    await new Promise((r) => setTimeout(r, 30));
  }
  return last;
}

describe("폰 보정 기록 REST", () => {
  it("「여기서 시작」 전 폰 눈은 남기지 않고, 시작 뒤 폰 자세를 영상 시각마다 남겨 내준다", async () => {
    const rt = mkdtempSync(join(tmpdir(), "calib-"));
    dirs.push(rt);
    const clips = join(rt, "videos");
    mkdirSync(clips);
    writeFileSync(join(clips, "sources.json"), JSON.stringify([{ source: "시나리오 2_(물컵)/일찍치움_1.MOV", ref: SHA, durationMs: 95447 }]));
    writeFileSync(join(clips, "placements.json"), JSON.stringify({
      takes: { "take-05": { title: "05 이른 컵 정리", source: "일찍치움_1.MOV", position: [10.77, 2.61], yawDeg: 117 } },
    }));
    srv = await startServer({
      env: { HUB: "memory", PORT: "0", PHONE_PORT: "0", PHONE_HOST: "127.0.0.1", RUNTIME_DIR: rt, HOME_ID: "mokryeon_180b",
        PHONE_VIDEO_DIR: clips, NOONCHI_LEARNING_SESSION: "calib" },
      log: () => {},
    });
    // 대시보드 녹화 재생은 영상마다 묻는다: 길이 없는 것은 오류가 아니다(404면 렌더 캡처가 오류로 끝난다)
    expect(await json(`/api/phone/camera-track/${SHA}`)).toMatchObject({ status: 200, json: { ok: true, track: null } });
    expect((await json("/api/phone/camera-track")).json).toEqual({
      ok: true, phone: { connected: false, started: false },
      videos: [{ sha: SHA, title: "05 이른 컵 정리", start: { position: [10.77, 2.61], yaw_deg: 117 }, points: 0 }],
    });
    expect((await json("/api/phone/start-pose", { position: [10.77, 2.61], yaw_deg: 117 })).status).toBe(200);

    const url = new URL(srv.phoneUrls[0]!);
    const ws: WebSocket = await openPhone(`ws://${url.host}/phone/events`, { options: { origin: url.origin } });
    const orientation = look(0, -0.2);
    // 시작 전: 창가 고정 추정 눈만 있다
    ws.send(JSON.stringify({ type: "pose", position: [0, 1.2, 0], orientation, epoch: "ep1" }));
    const before = await recordAt(0, (r) => r.reason === "not_started");
    expect(before).toEqual({ ok: true, recorded: false, points: 0, reason: "not_started" });
    expect((await json("/api/phone/camera-track")).json.phone).toEqual({ connected: true, started: false });

    ws.send(JSON.stringify({ type: "start", position: [0, 1.2, 0], orientation, epoch: "ep1" }));
    ws.send(JSON.stringify({ type: "pose", position: [0, 1.2, 0], orientation, epoch: "ep1" }));
    expect(await recordAt(0, (r) => r.recorded === true)).toEqual({ ok: true, recorded: true, points: 1 });
    // 폰이 보는 쪽(AR +x)으로 1m 걸음 → 평면에서 117° 쪽으로 1m
    ws.send(JSON.stringify({ type: "pose", position: [1, 1.2, 0], orientation, epoch: "ep1" }));
    const moved = await recordAt(250, (r) => r.points === 2 && r.recorded === true);
    expect(moved).toEqual({ ok: true, recorded: true, points: 2 });
    let track = (await json(`/api/phone/camera-track/${SHA}`)).json.track;
    for (let i = 0; i < 50 && Math.abs(track.points[1].position[0] - 10.316) > 0.01; i++) {
      // 1m 자세가 닿기 전 기록이면 같은 시각을 다시 보낸다(같은 ms는 마지막 것)
      await json(`/api/phone/camera-track/${SHA}`, { ms: 250, run: "calib-1" });
      track = (await json(`/api/phone/camera-track/${SHA}`)).json.track;
    }

    expect(track).toMatchObject({ version: 1, sha: SHA, home: "mokryeon_180b" });
    expect(track.points.map((p: Msg) => p.ms)).toEqual([0, 250]);
    expect(track.points[0].position[0]).toBeCloseTo(10.77, 2);
    expect(track.points[0].position[1]).toBeCloseTo(2.61, 2);
    expect(track.points[0].yaw_deg).toBeCloseTo(117, 1);
    expect(track.points[1].position[0]).toBeCloseTo(10.316, 2);
    expect(track.points[1].position[1]).toBeCloseTo(3.501, 2);
    const file = join(clips, `${SHA}.track.json`);
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(track);
    const listed = (await json("/api/phone/camera-track")).json;
    expect(listed.phone).toEqual({ connected: true, started: true });
    expect(listed.videos[0].points).toBe(2);
    ws.close();
  }, 20_000);

  it("영상 폴더가 없는 실행이면 기록·목록은 404, 영상별 길은 track null, 틀린 ms·기록 이름 없음은 400", async () => {
    const rt = mkdtempSync(join(tmpdir(), "calib-off-"));
    dirs.push(rt);
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: rt, HOME_ID: "mokryeon_180b" }, log: () => {} });
    expect(await json(`/api/phone/camera-track/${SHA}`)).toMatchObject({ status: 200, json: { ok: true, track: null } });
    expect((await json(`/api/phone/camera-track/${SHA}`, { ms: 0, run: "calib-1" })).status).toBe(404);
    expect((await json("/api/phone/camera-track")).status).toBe(404);
    await srv.close();
    const clips = join(rt, "videos");
    mkdirSync(clips);
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: rt, HOME_ID: "mokryeon_180b", PHONE_VIDEO_DIR: clips, NOONCHI_LEARNING_SESSION: "calib" }, log: () => {} });
    expect((await json(`/api/phone/camera-track/${SHA}`, { ms: -5, run: "calib-1" })).status).toBe(400);
    expect((await json(`/api/phone/camera-track/${SHA}`, { ms: 5 })).status).toBe(400);
    expect((await json(`/api/phone/camera-track/${SHA}`, { ms: "x" })).status).toBe(400);
  }, 20_000);
});

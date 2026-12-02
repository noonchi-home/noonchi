// 폰 보정 기록 끝까지(startServer): 시작 자리 저장 → 폰 「여기서 시작」 → 폰 자세 → PC가 영상 시각을 보내면
// 그때 폰 눈이 PHONE_VIDEO_DIR/<sha>.track.json에 남고, GET으로 그 길을 내준다(없으면 track null).
// 구간 시작(POST …/<sha>/start): 좁은 방에서 구간마다 다시 서도 그 시각의 기록 점에 지금 폰 자세를 맞춰 길이 이어진다.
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

  it("구간 시작: 0~5초를 기록하고 폰 AR 원점이 바뀐 뒤 5초에서 「여기서 시작」하면 5~8초 길이 5초 점에서 끊김 없이 이어진다", async () => {
    const rt = mkdtempSync(join(tmpdir(), "calib-seg-"));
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
    const url = new URL(srv.phoneUrls[0]!);
    const ws: WebSocket = await openPhone(`ws://${url.host}/phone/events`, { options: { origin: url.origin } });
    const dir = (deg: number): [number, number] => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const along = (from: readonly number[], m: number): [number, number] => [from[0]! + dir(117)[0] * m, from[1]! + dir(117)[1] * m];
    const pointAt = async (ms: number) => ((await json(`/api/phone/camera-track/${SHA}`)).json.track?.points ?? []).find((p: Msg) => p.ms === ms);
    /** 폰 자세가 서버에 닿아 그 시각 점이 기대 자리가 될 때까지 같은 시각을 다시 보낸다(같은 ms는 마지막 것). */
    const recordUntil = async (ms: number, run: string, want: [number, number]) => {
      const end = Date.now() + 3000;
      let point: Msg | undefined;
      while (Date.now() < end) {
        await json(`/api/phone/camera-track/${SHA}`, { ms, run });
        point = await pointAt(ms);
        if (point && Math.hypot(point.position[0] - want[0], point.position[1] - want[1]) < 0.005) return point;
        await new Promise((r) => setTimeout(r, 20));
      }
      return point;
    };
    const until = async (ok: (r: Msg) => boolean) => {
      const end = Date.now() + 3000;
      let last: Msg = {};
      while (Date.now() < end) {
        last = (await json("/api/phone/camera-track")).json;
        if (ok(last)) return last;
        await new Promise((r) => setTimeout(r, 20));
      }
      return last;
    };

    // 첫 구간(0초): 영상 시작 자리에 맞추고 AR +x(보는 쪽)로 1초에 0.2m씩 5초
    const first = look(0, -0.2);
    ws.send(JSON.stringify({ type: "pose", position: [0, 1.2, 0], orientation: first, epoch: "ep1" }));
    expect((await until((r) => r.phone.connected)).phone).toEqual({ connected: true, started: false });
    expect((await json(`/api/phone/camera-track/${SHA}/start`, { ms: 0 })).json).toEqual({
      ok: true, started: true, start: { ms: null, position: [10.77, 2.61], yaw_deg: 117 },
    });
    // 맞춘 그 자세가 바로 0초 점이 된다
    expect(await recordUntil(0, "seg-1", [10.77, 2.61])).toMatchObject({ position: [10.77, 2.61] });
    for (let k = 1; k <= 5; k++) {
      ws.send(JSON.stringify({ type: "pose", position: [0.2 * k, 1.2, 0], orientation: first, epoch: "ep1" }));
      expect(await recordUntil(1000 * k, "seg-1", along([10.77, 2.61], 0.2 * k))).toBeDefined();
    }
    const at5 = await pointAt(5000);
    expect(at5.position[0]).toBeCloseTo(10.316, 2);
    expect(at5.position[1]).toBeCloseTo(3.501, 2);

    // 좁은 방에서 다시 섬: 폰 AR 원점이 바뀌고(새 epoch) 전혀 다른 AR 자리·방향(AR +z를 봄)이다
    const second = look(Math.PI / 2, -0.2);
    ws.send(JSON.stringify({ type: "pose", position: [3, 1.4, -2], orientation: second, epoch: "ep2" }));
    expect((await until((r) => !r.phone.started)).phone).toEqual({ connected: true, started: false });
    const seg = (await json(`/api/phone/camera-track/${SHA}/start`, { ms: 5000 })).json;
    expect(seg).toMatchObject({ ok: true, started: true, start: { ms: 5000, position: at5.position, yaw_deg: at5.yaw_deg } });
    // 움직이기 전 첫 점은 5초 점 그대로
    const joint = await recordUntil(5250, "seg-2", at5.position);
    expect(joint?.yaw_deg).toBeCloseTo(at5.yaw_deg, 1);
    for (let k = 1; k <= 3; k++) {
      ws.send(JSON.stringify({ type: "pose", position: [3, 1.4, -2 + 0.2 * k], orientation: second, epoch: "ep2" }));
      expect(await recordUntil(5000 + 1000 * k, "seg-2", along(at5.position, 0.2 * k))).toBeDefined();
    }

    const track = (await json(`/api/phone/camera-track/${SHA}`)).json.track;
    expect(track.points.map((p: Msg) => p.ms)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 5250, 6000, 7000, 8000]);
    // 이어짐: 한 칸마다 0.2m(5초 → 5.25초는 0), 방향은 늘 117°
    const steps = track.points.slice(1).map((p: Msg, i: number) => Math.hypot(p.position[0] - track.points[i].position[0], p.position[1] - track.points[i].position[1]));
    expect(steps.map((d: number) => Math.round(d * 100) / 100)).toEqual([0.2, 0.2, 0.2, 0.2, 0.2, 0, 0.2, 0.2, 0.2]);
    for (const p of track.points) expect(p.yaw_deg).toBeCloseTo(117, 0);
    const at8 = along(at5.position, 0.6);
    expect(track.points.at(-1).position[0]).toBeCloseTo(at8[0], 2);
    expect(track.points.at(-1).position[1]).toBeCloseTo(at8[1], 2);
    ws.close();
  }, 30_000);

  it("구간 시작: 영상 폴더가 없으면 404, 틀린 ms는 400, 폰 자세가 없으면 no_eye", async () => {
    const rt = mkdtempSync(join(tmpdir(), "calib-seg-off-"));
    dirs.push(rt);
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: rt, HOME_ID: "mokryeon_180b" }, log: () => {} });
    expect((await json(`/api/phone/camera-track/${SHA}/start`, { ms: 0 })).status).toBe(404);
    await srv.close();
    const clips = join(rt, "videos");
    mkdirSync(clips);
    writeFileSync(join(clips, "sources.json"), JSON.stringify([{ source: "a/일찍치움_1.MOV", ref: SHA }]));
    writeFileSync(join(clips, "placements.json"), JSON.stringify({
      takes: { "take-05": { title: "05 이른 컵 정리", source: "일찍치움_1.MOV", position: [10.77, 2.61], yawDeg: 117 } },
    }));
    srv = await startServer({ env: { HUB: "memory", PORT: "0", RUNTIME_DIR: rt, HOME_ID: "mokryeon_180b", PHONE_VIDEO_DIR: clips, NOONCHI_LEARNING_SESSION: "calib" }, log: () => {} });
    expect((await json(`/api/phone/camera-track/${SHA}/start`, { ms: -5 })).status).toBe(400);
    expect((await json(`/api/phone/camera-track/${SHA}/start`, { ms: "x" })).status).toBe(400);
    expect((await json(`/api/phone/camera-track/${SHA}/start`, { ms: 0 })).json).toEqual({
      ok: true, started: false, start: { ms: null, position: [10.77, 2.61], yaw_deg: 117 }, reason: "no_eye",
    });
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

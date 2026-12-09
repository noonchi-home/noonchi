// 폰 보정 기록(src/phone/sync/track.ts): PC가 보낸 영상 시각(ms)마다 지금 폰 눈 자세를 점으로 남겨 PHONE_VIDEO_DIR/<sha>.track.json에 쓴다.
// 기록 한 번(run: PC 「시작」·막대 이동마다 새로)이 덮은 구간 [첫 ms, 끝 ms] 안의 예전 기록 점은 지우고 새 점을 넣는다.
// 구간 시작(start): 막대 시각 이하 마지막 기록 점(영상 처음이거나 없으면 영상 시작 자리)에 지금 폰 자세를 맞추라고 폰에 보낸다.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EyePose } from "../src/contract/events.js";
import { CameraTrackError, CameraTrackRecorder } from "../src/phone/sync/track.js";

const SHA = "ab".repeat(32);
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "track-")); dirs.push(d); return d; };

/** 바꿀 수 있는 폰 눈과 서버 시계. starts: 구간 시작으로 폰에 맞추라고 보낸 자리·방향, phoneOk: 폰이 맞췄는지. */
function rig(dir: string) {
  const state = {
    now: 100_000, eye: null as null | { eye: EyePose; atMs: number; anchored: boolean },
    starts: [] as { position: [number, number]; yawDeg: number }[], phoneOk: true,
  };
  const recorder = new CameraTrackRecorder(dir, "mokryeon_180b", () => state.eye, () => state.now, (position, yawDeg) => {
    state.starts.push({ position, yawDeg });
    return state.phoneOk;
  });
  const look = (x: number, y: number, yaw: number, pitch = -10, height = 1.2, anchored = true) => {
    state.eye = { eye: { position: [x, y], yaw_deg: yaw, pitch_deg: pitch, height_m: height }, atMs: state.now, anchored };
  };
  return { state, recorder, look };
}
const fileOf = (dir: string) => JSON.parse(readFileSync(join(dir, `${SHA}.track.json`), "utf8"));
const msX = (dir: string) => fileOf(dir).points.map((p: { ms: number; position: number[] }) => [p.ms, p.position[0]]);

describe("폰 보정 기록", () => {
  it("저장 형식: {version:1, sha, home, points:[{ms, position, yaw_deg, pitch_deg, height_m}]}", () => {
    const dir = tempDir();
    const { recorder, look } = rig(dir);
    look(10.8, 2.5, 115, -12, 1.3);
    expect(recorder.record(SHA, 0, "r1")).toEqual({ recorded: true, points: 1 });
    look(10.6, 2.9, 120);
    expect(recorder.record(SHA, 250, "r1")).toEqual({ recorded: true, points: 2 });
    expect(fileOf(dir)).toEqual({
      version: 1, sha: SHA, home: "mokryeon_180b",
      points: [
        { ms: 0, position: [10.8, 2.5], yaw_deg: 115, pitch_deg: -12, height_m: 1.3 },
        { ms: 250, position: [10.6, 2.9], yaw_deg: 120, pitch_deg: -10, height_m: 1.2 },
      ],
    });
  });

  it("점은 ms 차례이고 같은 ms면 마지막 기록만 남는다(멈춘 동안 같은 시각)", () => {
    const dir = tempDir();
    const { recorder, look } = rig(dir);
    look(1, 1, 0);
    recorder.record(SHA, 500, "r1");
    look(2, 2, 90);
    recorder.record(SHA, 250, "r1");
    look(3, 3, 180);
    expect(recorder.record(SHA, 500, "r1")).toEqual({ recorded: true, points: 2 });
    expect(msX(dir)).toEqual([[250, 2], [500, 3]]);
  });

  it("되감아 다시 기록하면 이번 기록이 덮은 [첫 ms, 끝 ms] 안의 예전 점을 지우고 새 점을 넣는다", () => {
    const dir = tempDir();
    const { recorder, look } = rig(dir);
    for (const ms of [0, 250, 500, 750, 1000]) { look(1, 0, 0); recorder.record(SHA, ms, "first"); }
    // 0.3초로 되감아 0.55초까지: 예전 500만 구간 안
    look(2, 0, 0);
    recorder.record(SHA, 300, "again");
    look(3, 0, 0);
    recorder.record(SHA, 550, "again");
    expect(msX(dir)).toEqual([[0, 1], [250, 1], [300, 2], [550, 3], [750, 1], [1000, 1]]);
    // 같은 기록이 0.8초까지 가면 구간이 [300, 800]으로 넓어져 예전 750도 지우고, 이번 기록의 점은 그대로
    look(4, 0, 0);
    expect(recorder.record(SHA, 800, "again")).toEqual({ recorded: true, points: 6 });
    expect(msX(dir)).toEqual([[0, 1], [250, 1], [300, 2], [550, 3], [800, 4], [1000, 1]]);
  });

  it("영상 시각 정렬: 점의 ms는 서버 시계가 아니라 PC가 보낸 영상 시각이고 정수 ms로 반올림한다", () => {
    const dir = tempDir();
    const { state, recorder, look } = rig(dir);
    state.now = 9_000_000;
    look(4, 5, 30);
    recorder.record(SHA, 1234.6, "r1");
    expect(fileOf(dir).points[0].ms).toBe(1235);
  });

  it("폰 눈이 없거나 1초 넘게 늦었거나 「여기서 시작」 전이면 점을 남기지 않는다", () => {
    const dir = tempDir();
    const { state, recorder, look } = rig(dir);
    expect(recorder.record(SHA, 0, "r1")).toEqual({ recorded: false, points: 0, reason: "no_eye" });
    look(1, 1, 0, -10, 1.2, false);
    expect(recorder.record(SHA, 0, "r1")).toEqual({ recorded: false, points: 0, reason: "not_started" });
    look(1, 1, 0);
    state.now += 1001;
    expect(recorder.record(SHA, 0, "r1")).toEqual({ recorded: false, points: 0, reason: "stale_eye" });
    expect(existsSync(join(dir, `${SHA}.track.json`))).toBe(false);
    state.now -= 1;
    expect(recorder.record(SHA, 0, "r1")).toEqual({ recorded: true, points: 1 });
  });

  it("이미 있는 기록 파일에 이어 쓰고, 기록 없는 영상은 null이다", () => {
    const dir = tempDir();
    writeFileSync(join(dir, `${SHA}.track.json`), JSON.stringify({
      version: 1, sha: SHA, home: "mokryeon_180b", points: [{ ms: 100, position: [7, 7], yaw_deg: 10, pitch_deg: 0, height_m: 1 }],
    }));
    const { recorder, look } = rig(dir);
    expect(recorder.get(SHA)?.points.map((p) => p.ms)).toEqual([100]);
    look(8, 8, 20);
    recorder.record(SHA, 50, "r1");
    expect(msX(dir)).toEqual([[50, 8], [100, 7]]);
    expect(recorder.get("cd".repeat(32))).toBeNull();
  });

  it("영상 목록: sources.json의 영상(제외 뺌)에 placements.json의 이름·시작 자리(원본 파일 이름으로 짝)와 기록 점 수를 붙인다", () => {
    const dir = tempDir();
    const tv = "cd".repeat(32);
    writeFileSync(join(dir, "sources.json"), JSON.stringify([
      { source: "시나리오 1_(티비)/티비꺼줌.MOV", ref: tv, durationMs: 46805 },
      { source: "시나리오 2_(물컵)/치우기 감독판.MOV", excluded: "director_cut" },
      { source: "시나리오 2_(물컵)/물컵치우기(기다림x).MOV", ref: SHA, durationMs: 89212 },
    ]));
    writeFileSync(join(dir, "placements.json"), JSON.stringify({
      home: "mokryeon_180b", takes: { "take-04": { title: "04 남은 컵 정리", source: "물컵치우기(기다림x).MOV", position: [10.77, 2.59], look_at: [9.76, 4.53], yawDeg: 118 } },
    }));
    const { recorder, look } = rig(dir);
    look(1, 1, 0);
    recorder.record(SHA, 0, "r1");
    recorder.record(SHA, 250, "r1");
    expect(recorder.videos()).toEqual([
      { sha: SHA, title: "04 남은 컵 정리", start: { position: [10.77, 2.59], yaw_deg: 118 }, points: 2 },
      { sha: tv, title: "티비꺼줌", start: null, points: 0 },
    ]);
  });

  it("재생 설정: placements.json 촬영 칸의 track · walks(원본 파일 이름으로 짝), 없으면 pose · 빈 걷기", () => {
    const dir = tempDir();
    const tv = "cd".repeat(32), cup = "ef".repeat(32);
    writeFileSync(join(dir, "sources.json"), JSON.stringify([
      { source: "시나리오 2_(물컵)/물컵치우기(기다림x).MOV", ref: SHA },
      { source: "시나리오 2_(물컵)/치우기기다리기.MOV", ref: tv },
      { source: "시나리오 1_(티비)/티비꺼줌.MOV", ref: cup },
    ]));
    const walks = [{ fromMs: 45800, toMs: 52300, to: "table" }, { fromMs: 79200, toMs: 94200, to: "standby", room: "living" }];
    writeFileSync(join(dir, "placements.json"), JSON.stringify({ home: "mokryeon_180b", takes: {
      "take-04": { title: "04", source: "물컵치우기(기다림x).MOV", position: [10.77, 2.59], yawDeg: 118, track: "video", walks },
      "take-08": { title: "08", source: "치우기기다리기.MOV", position: [10.84, 2.54], yawDeg: 116, track: "yaw" },
    } }));
    const { recorder } = rig(dir);
    expect(recorder.replay(SHA)).toEqual({ use: "video", walks });
    expect(recorder.replay(tv)).toEqual({ use: "yaw", walks: [] });
    expect(recorder.replay(cup)).toEqual({ use: "pose", walks: [] });
    expect(recorder.replay("12".repeat(32))).toEqual({ use: "pose", walks: [] });
  });

  it("재생 설정이 틀리면(모르는 track, 거꾸로 · 겹친 걷기, 방 없는 대기 자리) 그 영상은 CameraTrackError", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "sources.json"), JSON.stringify([{ source: "a/물컵치우기(기다림x).MOV", ref: SHA }]));
    const { recorder } = rig(dir);
    for (const bad of [
      { track: "both" },
      { track: "video", walks: [{ fromMs: 5000, toMs: 4000, to: "table" }] },
      { track: "video", walks: [{ fromMs: 1000, toMs: 5000, to: "table" }, { fromMs: 4000, toMs: 6000, to: "sink" }] },
      { track: "video", walks: [{ fromMs: 1000, toMs: 2000, to: "standby" }] },
    ]) {
      writeFileSync(join(dir, "placements.json"), JSON.stringify({ takes: { t: { title: "04", source: "물컵치우기(기다림x).MOV", position: [1, 1], yawDeg: 0, ...bad } } }));
      expect(() => recorder.replay(SHA), JSON.stringify(bad)).toThrow(CameraTrackError);
    }
  });

  it("09에 저장된 경유점과 시선 보정 시각을 원래 순서와 정밀도로 읽는다", () => {
    const dir = tempDir();
    const walks = [{fromMs:48500,toMs:55500,to:"table",path:[[9.3,2.7],[9.3,4.5]]}];
    const yawLead = [[10000,1900],[90000,1100]];
    writeFileSync(join(dir,"sources.json"), JSON.stringify([{source:"09.MOV",ref:SHA}]));
    writeFileSync(join(dir,"placements.json"), JSON.stringify({takes:{
      t:{title:"09",source:"09.MOV",position:[10.8,2.7],yawDeg:117,track:"video",walks,yawLead}
    }}));
    expect(rig(dir).recorder.replay(SHA)).toEqual({use:"video",walks,yawLead,start:[10.8,2.7],startYaw:117});
  });

  it("로봇이 떠나지 않은 영상(08 타이머 뒤 복귀)은 이동 명령 때 그릴 가려던 길(plans)을 읽는다", () => {
    const dir = tempDir();
    const plans = {table:[[9.3,2.54],[9.3,4.5]]};
    writeFileSync(join(dir,"sources.json"), JSON.stringify([{source:"08.MOV",ref:SHA}]));
    writeFileSync(join(dir,"placements.json"), JSON.stringify({takes:{
      t:{title:"08",source:"08.MOV",position:[10.84,2.54],yawDeg:116,track:"yaw",plans}
    }}));
    expect(rig(dir).recorder.replay(SHA)).toEqual({use:"yaw",walks:[],plans});
    writeFileSync(join(dir,"placements.json"), JSON.stringify({takes:{
      t:{title:"08",source:"08.MOV",position:[10.84,2.54],yawDeg:116,track:"yaw",plans:{bed:[[1,1]]}}
    }}));
    expect(() => rig(dir).recorder.replay(SHA)).toThrow(CameraTrackError);
  });

  it("영상 목록: macOS에서 온 sources.json의 NFD 한글 이름도 placements.json의 NFC 이름과 짝짓는다", () => {
    const dir = tempDir();
    const nfd = "시나리오 2_(물컵)/물컵치우기(기다림x).MOV".normalize("NFD");
    expect(nfd).not.toBe(nfd.normalize("NFC"));
    writeFileSync(join(dir, "sources.json"), JSON.stringify([{ source: nfd, ref: SHA }]));
    writeFileSync(join(dir, "placements.json"), JSON.stringify({
      takes: { "take-04": { title: "04 남은 컵 정리", source: "물컵치우기(기다림x).MOV".normalize("NFC"), position: [10.77, 2.59], yawDeg: 118 } },
    }));
    const { recorder } = rig(dir);
    expect(recorder.videos()).toEqual([{ sha: SHA, title: "04 남은 컵 정리", start: { position: [10.77, 2.59], yaw_deg: 118 }, points: 0 }]);
  });

  it("영상 목록: sources.json이 없으면 빈 목록, placements.json이 없으면 시작 자리는 모두 null", () => {
    const dir = tempDir();
    const { recorder } = rig(dir);
    expect(recorder.videos()).toEqual([]);
    writeFileSync(join(dir, "sources.json"), JSON.stringify([{ source: "a/물컵치우기(기다림x).MOV", ref: SHA }]));
    expect(recorder.videos()).toEqual([{ sha: SHA, title: "물컵치우기(기다림x)", start: null, points: 0 }]);
  });

  it("폰 상태: 1초 안에 온 눈이면 연결됨, 그 눈에 변환이 있으면 여기서 시작 완료", () => {
    const { state, recorder, look } = rig(tempDir());
    expect(recorder.phone()).toEqual({ connected: false, started: false });
    look(1, 1, 0, -10, 1.2, false);
    expect(recorder.phone()).toEqual({ connected: true, started: false });
    look(1, 1, 0);
    expect(recorder.phone()).toEqual({ connected: true, started: true });
    state.now += 1001;
    expect(recorder.phone()).toEqual({ connected: false, started: false });
  });

  it("구간 시작: 막대 시각 이하의 마지막 기록 점에 지금 폰 자세를 맞추고, 영상 처음(0)이거나 그 앞 점이 없으면 영상 시작 자리", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "sources.json"), JSON.stringify([{ source: "a/물컵치우기(기다림x).MOV", ref: SHA }]));
    writeFileSync(join(dir, "placements.json"), JSON.stringify({
      takes: { "take-04": { title: "04 남은 컵 정리", source: "물컵치우기(기다림x).MOV", position: [10.77, 2.59], yawDeg: 118 } },
    }));
    const { state, recorder, look } = rig(dir);
    look(2, 0, 92);
    recorder.record(SHA, 2500, "seg-1");
    look(3, 0, 93);
    recorder.record(SHA, 5000, "seg-1");
    expect(recorder.start(SHA, 5000)).toEqual({ started: true, start: { ms: 5000, position: [3, 0], yaw_deg: 93 } });
    expect(recorder.start(SHA, 4999.6)).toEqual({ started: true, start: { ms: 5000, position: [3, 0], yaw_deg: 93 } });
    expect(recorder.start(SHA, 4999)).toEqual({ started: true, start: { ms: 2500, position: [2, 0], yaw_deg: 92 } });
    expect(recorder.start(SHA, 1000)).toEqual({ started: true, start: { ms: null, position: [10.77, 2.59], yaw_deg: 118 } });
    // 0초에 기록 점이 있어도 첫 구간은 영상 시작 자리
    look(9, 9, 10);
    recorder.record(SHA, 0, "other");
    expect(recorder.start(SHA, 0)).toEqual({ started: true, start: { ms: null, position: [10.77, 2.59], yaw_deg: 118 } });
    expect(state.starts).toEqual([
      { position: [3, 0], yawDeg: 93 }, { position: [3, 0], yawDeg: 93 }, { position: [2, 0], yawDeg: 92 },
      { position: [10.77, 2.59], yawDeg: 118 }, { position: [10.77, 2.59], yawDeg: 118 },
    ]);
    // 구간 시작은 점을 남기거나 지우지 않는다
    expect(msX(dir)).toEqual([[0, 9], [2500, 2], [5000, 3]]);
  });

  it("구간 시작: 시작 자리가 없으면 no_start(폰에 보내지 않음), 폰 자세를 맞추지 못하면 no_eye", () => {
    const dir = tempDir();
    const { state, recorder, look } = rig(dir);
    expect(recorder.start(SHA, 3000)).toEqual({ started: false, start: null, reason: "no_start" });
    expect(state.starts).toEqual([]);
    look(4, 1, 30);
    recorder.record(SHA, 2000, "seg-1");
    state.phoneOk = false;
    expect(recorder.start(SHA, 3000)).toEqual({ started: false, start: { ms: 2000, position: [4, 1], yaw_deg: 30 }, reason: "no_eye" });
    expect(() => recorder.start("../x", 0)).toThrow();
    expect(() => recorder.start(SHA, -1)).toThrow();
    expect(() => recorder.start(SHA, Number.NaN)).toThrow();
  });

  it("sha가 16진 64자가 아니거나 ms가 0 미만·숫자 아님이거나 기록 이름이 비면 거절한다", () => {
    const { recorder, look } = rig(tempDir());
    look(1, 1, 0);
    expect(() => recorder.record("../x", 0, "r1")).toThrow();
    expect(() => recorder.get("../x")).toThrow();
    expect(() => recorder.record(SHA, -1, "r1")).toThrow();
    expect(() => recorder.record(SHA, Number.NaN, "r1")).toThrow();
    expect(() => recorder.record(SHA, 0, "")).toThrow();
  });
});

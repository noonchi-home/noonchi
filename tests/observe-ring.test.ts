import { describe, expect, it } from "vitest";
import { FrameRing, captureTime, sha256 } from "../src/observe/ring.js";
import type { EngineFrame } from "../src/contract/observe.js";

const frame = (id: string, at: number, body = id): EngineFrame => ({ id, capturedAtMs: at, latestAtMs: at, jpeg: Buffer.from(body), sha256: sha256(Buffer.from(body)), width: 1, height: 1, eye: null, view: null });

describe("프레임 고리", () => {
  it("최근 20초만 두고 촬영 시각 순서로 둔다", () => {
    const r = new FrameRing();
    r.push(frame("a", 0)); r.push(frame("c", 21_000)); r.push(frame("b", 10_000));
    expect(r.frames().map((f) => f.id)).toEqual(["b", "c"]);
  });
  it("VLM 창은 빠른 프레임(vlm: false)을 빼고 VLM 프레임만 고른다", () => {
    const r = new FrameRing();
    for (let i = 0; i <= 100; i++) r.push({ ...frame(`f${i}`, i * 100), vlm: i % 20 === 0 });
    const last = r.frames().at(-1)!;
    expect(r.window(last, 5, 10_000).map((f) => f.id)).toEqual(["f20", "f40", "f60", "f80", "f100"]);
    // 지금 프레임이 빠른 프레임이어도 그 프레임은 넣는다(앞 장은 VLM 프레임만)
    r.push({ ...frame("f101", 10_100), vlm: false });
    expect(r.window(r.frames().at(-1)!, 3, 10_000).map((f) => f.id)).toEqual(["f80", "f100", "f101"]);
  });
  it("직전 프레임과 같은 사진이면 버리고 센다", () => {
    const r = new FrameRing();
    expect(r.push(frame("a", 0, "same"))).toBe("added");
    expect(r.push(frame("b", 1000, "same"))).toBe("duplicate");
    expect(r.dropped).toBe(1);
    expect(r.get("b")).toBeUndefined();
  });
  it("컵을 들고 개수대로 간 사람의 손동작은 현재·다음 요청 모두 원래 시간 범위의 사진으로 본다", () => {
    const times = [40_603, 42_665, 44_572, 46_606, 47_093, 47_619, 48_091, 48_662, 49_585, 50_561];
    const anchors = new Set([0, 1, 2, 3, 7, 9]);
    const frames = times.map((at, i) => ({...frame(String(i), at), vlm:anchors.has(i)}));
    const r = new FrameRing();
    const cup = {carried:(f:EngineFrame) => f === frames[2], atSink:(f:EngineFrame) => f === frames[7]};
    for (const f of frames) r.push(f);
    const picked = (index:number) => r.window(frames[index]!,5,9_000,cup).map(f => f.capturedAtMs);
    expect(picked(7)).toEqual(times.slice(0,8));
    expect(picked(9)).toEqual([...times.slice(1,8),times[9]]);
    expect(r.window(frames[9]!,5,9_000,{...cup,carried:() => false}).map(f => f.id)).toEqual(["1","2","3","7","9"]);
  });
  it("손동작 후보에서 붙잡은 사진과 같은 사진을 제외하고 연결 변경·되감기에서 창을 새로 시작한다", () => {
    const r = new FrameRing();
    const put = (i:number, vlm:boolean, body=String(i), stream="a", offsetMs=i, held=false) => {
      const f = {...frame(String(i),i*500,body),vlm};
      r.push(f,{stream,offsetMs,...(held ? {resendAfterMs:0} : {})});
      return f;
    };
    const first = put(0,true);
    put(1,false,"still","a",1,true);
    put(2,false,"same"); put(3,false,"same");
    const sink = put(4,true);
    const cue = {carried:(f:EngineFrame) => f===first,atSink:(f:EngineFrame) => f===sink};
    expect(r.window(sink,5,9_000,cue).map(f=>f.id)).toEqual(["0","2","4"]);
    const held = put(5,true,"still-frame","a",5,true);
    expect(r.window(held,5,9_000,cue).map(f=>f.id)).toEqual(["0","4","5"]);
    const restart = put(6,true,"still-frame","b",10);
    expect(r.window(restart,5,9_000,cue)).toEqual([restart]);
    const rewind = put(7,true,"still-frame","b",0);
    expect(r.window(rewind,5,9_000,cue)).toEqual([rewind]);
  });
  it("가장 새 프레임보다 20초 넘게 앞선 프레임은 넣지 않고 stale", () => {
    const r = new FrameRing();
    r.push(frame("a", 30_000));
    expect(r.push(frame("b", 9_999))).toBe("stale");
    expect(r.push(frame("c", 10_000))).toBe("added");
    expect(r.frames().map((f) => f.id)).toEqual(["c", "a"]);
  });
});

describe("captureTime", () => {
  it("폰 동기 시각이 있으면 오차만큼 이른 시각(가장 이른 가능 시각)", () => {
    expect(captureTime({ receivedAtMs: 10_000, capturedAt: 9_900, timeErrMs: 30 })).toEqual({ atMs: 9_870, latestMs: 9_930, source: "phone" });
  });
  it("받은 시각보다 늦을 수 없다", () => {
    expect(captureTime({ receivedAtMs: 10_000, capturedAt: 10_500, timeErrMs: 10 })).toMatchObject({ atMs: 10_000, latestMs: 10_000 });
  });
  it("동기 정보가 없거나 오차가 없으면 받은 시각(received)", () => {
    expect(captureTime({ receivedAtMs: 10_000, capturedAt: 9_900 })).toEqual({ atMs: 10_000, latestMs: 10_000, source: "received" });
    expect(captureTime({ receivedAtMs: 10_000 })).toEqual({ atMs: 10_000, latestMs: 10_000, source: "received" });
  });
});

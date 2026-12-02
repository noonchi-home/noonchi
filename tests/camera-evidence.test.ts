// 실시간 폰 카메라와 녹화 재생은 같은 카메라 근거다(tests/video-mode-parity.test.ts 「서버 묶음에는 영상 모드 갈래가 없다」).
// 서버 묶음(src/server/home/)은 공용 함수(src/shared/manual-learning.ts)로 카메라 근거를 보고, 실시간과 녹화가 같은 규칙으로 돈다.
import { describe, expect, it } from "vitest";
import type { Bus, Envelope } from "../src/bus/index.js";
import type { ManualEvidence } from "../src/contract/manual-learning.js";
import type { NodeDelivery } from "../src/contract/node-delivery.js";
import type { WorldView } from "../src/contract/world.js";
import type { HomeCore } from "../src/server/home/core.js";
import { ManualCupFeed } from "../src/server/home/manual-cup.js";
import { sessionBus } from "../src/server/home/node-deliveries.js";
import { cameraRun, cameraSource, sameCameraRun } from "../src/shared/manual-learning.js";

const phoneAt = (ref: string, offsetMs: number): ManualEvidence => ({ ref, offsetMs, medium: "phone" });
const filmAt = (ref: string, offsetMs: number): ManualEvidence => ({ ref, offsetMs, medium: "video" });

describe("카메라 근거 공용 함수", () => {
  it("카메라 출처는 실시간 폰(camera)과 녹화(video)다", () => {
    expect(["camera", "video", "light_sensor", "thinq", "twin", "unknown", undefined].map(cameraSource)).toEqual([true, true, false, false, false, false, false]);
  });

  it("카메라 흐름: 실시간 폰 사진은 그 기동 ref, 녹화 사진은 그 재생 실행, 그 밖 근거는 없다", () => {
    const recorded = (e: ManualEvidence) => (e.ref === "clip" ? "run-1" : undefined);
    expect(cameraRun(phoneAt("live:b1", 5), recorded)).toBe("live:b1");
    expect(cameraRun(filmAt("clip", 5), recorded)).toBe("run-1");
    expect(cameraRun(filmAt("other", 5), recorded)).toBeUndefined();
    expect(cameraRun({ ref: "x", offsetMs: 5, medium: "external" }, recorded)).toBeUndefined();
  });

  it("같은 카메라 흐름의 차례: 같은 매체·ref·흐름이고 앞이 먼저다. 실시간과 녹화가 같은 규칙이다", () => {
    const runs = new Map<ManualEvidence, string>();
    const a = filmAt("clip", 100), b = filmAt("clip", 200), c = filmAt("clip", 300);
    runs.set(a, "run-1"); runs.set(b, "run-1"); runs.set(c, "run-2");
    const recorded = (e: ManualEvidence) => runs.get(e);
    expect(sameCameraRun(phoneAt("live:b1", 100), phoneAt("live:b1", 200), recorded)).toBe(true);
    expect(sameCameraRun(a, b, recorded)).toBe(true);
    // 앞뒤가 바뀜·같은 때·다른 ref·다른 매체·다른 재생 실행·빈 근거
    expect(sameCameraRun(phoneAt("live:b1", 200), phoneAt("live:b1", 100), recorded)).toBe(false);
    expect(sameCameraRun(phoneAt("live:b1", 100), phoneAt("live:b1", 100), recorded)).toBe(false);
    expect(sameCameraRun(phoneAt("live:b1", 100), phoneAt("live:b2", 200), recorded)).toBe(false);
    expect(sameCameraRun(phoneAt("clip", 100), filmAt("clip", 200), recorded)).toBe(false);
    expect(sameCameraRun(b, c, recorded)).toBe(false);
    expect(sameCameraRun(null, b, recorded)).toBe(false);
  });
});

describe("전달 기록: 카메라로 본 전원 변화", () => {
  const epoch = { home: "house#1", boot: "one" };
  const clip = { ref: "sha256:" + "a1".repeat(32), offsetMs: 8900 };
  function deliver(topic: "/perception/scene" | "/device/changes", body: unknown): NodeDelivery {
    const written: NodeDelivery[] = [];
    const raw = { publish: () => {}, subscribe: () => () => {}, close: async () => {} } as unknown as Bus;
    // 1000은 녹화 사진, 2000은 실시간 폰 사진
    const bus = sessionBus(raw, epoch, { session: "s", cursor: 1 }, () => 9000, e => written.push(e),
      at => (at === 1000 ? clip : null), at => (at === 1000 ? "video" : "camera"));
    const header = { home: epoch.home, boot: epoch.boot, node: topic === "/device/changes" ? "devices" : "perception", inst: "i", seq: 1, stamp: 50 };
    bus.didReceive!({ topic, key: "k", header, body } as unknown as Envelope<"/perception/scene">, topic === "/device/changes" ? "goal" : "world");
    return written[0]!;
  }
  const power = (seenAt: number, source: "camera" | "video") => {
    const at = new Date(seenAt).toISOString();
    return { id: "tv", note: { source }, state: { id: "tv", online: true, twin: { power: "off" }, matter: {}, updatedAt: at,
      vision: { at, applied: true, twin: { power: "off" }, evidence: { power: { seenAt, explicit: true } } } } };
  };

  it("실시간 폰 카메라로 본 전원 변화도 실시간 사진처럼 녹화 칸(recording: null)을 단다", () => {
    const frame = deliver("/perception/scene", { kind: "scene", frame_id: "f", observed_ms: 2000, scene: { observations: [] } });
    expect(frame).toHaveProperty("recording", null);
    const live = deliver("/device/changes", power(2000, "camera"));
    expect(live).toMatchObject({ topic: "/device/changes", observed_ms: 2000 });
    expect(live).toHaveProperty("recording", null);
  });

  it("녹화로 본 전원 변화는 그 사진의 녹화 자리를 단다", () => {
    expect(deliver("/device/changes", power(1000, "video"))).toMatchObject({ observed_ms: 1000, recording: clip });
  });
});

describe("사진으로 본 컵 움직임: 실시간 폰과 녹화가 같은 규칙", () => {
  const boot = "b1", live = "live:" + boot;
  const motion = { action: "cup_left", cup: "cup_1", at: 3000, drinking_ms: 1000, left_ms: 2000, table: "dining" } as const;
  const world = { objects: [], household_photo: { image_cup_motion: motion } } as unknown as WorldView;
  /** 컵 에피소드 하나(그 장면 source)와 카메라 입력을 가진 가짜 집. dispatchable(key, run): 그 관찰에서 실행해도 되는가. */
  function feed(source: string, input: (at: number) => ManualEvidence | null, playing: string | undefined,
    runOf: (e: ManualEvidence) => string | undefined, dispatchable: (key: string, run?: string) => boolean) {
    const cup = { id: "cup_1", episode: "ep1", scene: source, onTable: true, contents: "unknown", left: true, nextKnown: false, pending: true, sent: false };
    const core = {
      epoch: { boot, home: "h#1" },
      phone: {
        videoRun: (e?: ManualEvidence) => (e ? runOf(e) : playing),
        cameraInput: (_ref: string, at: number) => ({ evidence: input(at) }),
      },
      manual: { latest: () => ({ runtime: { cup } }), canDispatchFrom: dispatchable },
    } as unknown as HomeCore;
    const f = new ManualCupFeed(core);
    f.reset(source, 0);
    return f;
  }
  const liveEntry = (key: string, run?: string) => key === "ep1" && run === undefined;

  it("실시간 폰 흐름에서 차례로 찍힌 사진의 컵 움직임은 받아들인다", () => {
    expect(feed(live, at => phoneAt(live, at), undefined, () => undefined, liveEntry).picturedOnSource(world)).toBe(true);
  });

  it("실시간이어도 다른 기동의 사진이 끼거나 실행할 수 없는 관찰이면 받지 않는다", () => {
    expect(feed(live, at => phoneAt(at === 2000 ? "live:b0" : live, at), undefined, () => undefined, liveEntry).picturedOnSource(world)).toBe(false);
    expect(feed(live, at => phoneAt(live, at), undefined, () => undefined, () => false).picturedOnSource(world)).toBe(false);
    expect(feed(live, () => null, undefined, () => undefined, liveEntry).picturedOnSource(world)).toBe(false);
  });

  it("싱크대에 넣은 사람: 들고 간 사진과 넣은 사진이 같은 카메라 흐름에서 차례로 찍혔을 때만 사용자로 적는다(실시간·녹화 같은 규칙)", () => {
    const cupInSink = { id: "cup_1", cls: "cup", status: "present", followed_by: null,
      facts: { place: { value: "in_sink", certainty: "confirmed", at_ms: 5000, since_ms: 5000 } },
      handling: { actor: "resident", action: "place_in_sink", at_ms: 5000, prior_carry_ms: 3000 } };
    const sinkWorld = { objects: [cupInSink], person: { count: 0, holding: [] } } as unknown as WorldView;
    function actor(input: (at: number) => ManualEvidence, runOf: (e: ManualEvidence) => string | undefined) {
      const seen: string[] = [];
      const core = {
        epoch: { boot, home: "h#1" }, nowMs: () => 6000,
        phone: { videoRun: (e?: ManualEvidence) => (e ? runOf(e) : undefined), cameraInput: (_ref: string, at: number) => ({ evidence: input(at) }) },
        manual: { observe: (o: { signal: string; actor: string }) => seen.push(`${o.signal}:${o.actor}`) },
      } as unknown as HomeCore;
      const f = new ManualCupFeed(core);
      f.reset(input(0).ref, 0);
      f.event({ kind: "put_away", cup: "cup_1", atMs: 5500, by: "resident" } as never, sinkWorld);
      return seen;
    }
    expect(actor(at => phoneAt(live, at), () => undefined)).toEqual(["cup_in_sink:resident"]);
    expect(actor(at => phoneAt(at === 3000 ? "live:b0" : live, at), () => undefined)).toEqual(["cup_in_sink:unknown"]);
    expect(actor(at => filmAt("clip", at), () => "run-1")).toEqual(["cup_in_sink:resident"]);
    expect(actor(at => filmAt("clip", at), e => (e.offsetMs === 3000 ? "run-0" : "run-1"))).toEqual(["cup_in_sink:unknown"]);
    expect(actor(at => filmAt("clip", at === 3000 ? 9000 : at), () => "run-1")).toEqual(["cup_in_sink:unknown"]);
  });

  it("녹화: 지금 재생 실행의 같은 영상에서 차례로 찍힌 사진이면 받고, 다른 실행의 사진이 끼면 받지 않는다", () => {
    const recordedEntry = (key: string, run?: string) => key === "ep1" && run === "run-1";
    expect(feed("clip", at => filmAt("clip", at + 100), "run-1", () => "run-1", recordedEntry).picturedOnSource(world)).toBe(true);
    expect(feed("clip", at => filmAt("clip", at + 100), "run-1", e => (e.offsetMs === 2100 ? undefined : "run-1"), recordedEntry).picturedOnSource(world)).toBe(false);
    expect(feed("clip", at => filmAt("clip", at + 100), undefined, () => undefined, recordedEntry).picturedOnSource(world)).toBe(false);
  });
});

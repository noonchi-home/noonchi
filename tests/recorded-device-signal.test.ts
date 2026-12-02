// 녹화 읽기 연결(src/devices/relay/recorded.ts): 영상 옆 녹화 가전 신호를 재생 위치에 맞춰 TV 중계 연결(RelayLink)과 같은 길로 허브에 넣는다.
// 근거는 powerEvidence 한 함수가 만든다: 실시간 중계 읽기는 원본 위치가 없어 live 가전 근거 그대로, 녹화 신호는 그 영상 위치 근거다.
// 09 시나리오 3 전체: 사용자가 소파에서 리모컨으로 TV를 켠 원본 프레임 1136(37.867초).
import { describe, expect, it } from "vitest";
import type { ManualEvidence, ManualObservation } from "../src/contract/manual-learning.js";
import { observedPower, powerEvidence } from "../src/devices/power-evidence.js";
import { MemoryHub } from "../src/devices/hub/memory.js";
import { SignalHub } from "../src/devices/hub/signals.js";
import { RelayLink } from "../src/devices/relay/link.js";
import { RecordedRelay, recordedSignals } from "../src/devices/relay/recorded.js";
import { ManualLearning } from "../src/brain/manual/store.js";
import { loadTwin } from "../src/layout/twin-files.js";

const TV = "tv_living";
const CLIP = "sha256:" + "a".repeat(64);
const FILE = recordedSignals({ source: CLIP, signals: [{ device: TV, power: "on", offsetMs: 37_867, frame: 1136, seen: "소파에 앉은 사용자가 리모컨을 TV 쪽으로 다 뻗어 겨눈 첫 프레임" }] });

function relayed(client: ConstructorParameters<typeof RelayLink>[0]["client"]) {
  const inner = MemoryHub.fromTwin(loadTwin(undefined, { home: "apartment" }));
  const hub = new SignalHub(inner, { [TV]: { kind: "relay", deviceId: TV } });
  const link = new RelayLink({ client, world: inner, pairs: { [TV]: TV }, pollMs: 0 });
  hub.setRelay(link);
  /** 서버가 /device/changes로 내는 몸(observe.ts가 받는 꼴). */
  const change = () => { const state = hub.get(TV)!; return { id: TV, state, note: { source: hub.powerSource(state), power: hub.powerStamp(TV), kind: "tv" } }; };
  return { hub, link, change };
}

describe("녹화 읽기 연결", () => {
  it("실시간 중계 읽기는 원본 위치가 없어 근거가 그대로 live 가전 근거다", async () => {
    const { link, change } = relayed({ state: async () => ({ power: "on" }), command: async () => ({ ok: true, outcome: "done" }) });
    await link.refresh(TV);
    const fact = observedPower(change() as never)!;
    let asked = 0;
    const evidence = powerEvidence(fact, "live:boot", () => undefined, () => { asked++; return null; });
    expect(evidence).toEqual({ ref: "live:boot", offsetMs: fact.observed, medium: "device" });
    expect(asked).toBe(0);
  });

  it("녹화 신호는 재생이 그 위치에 이르러야 켜짐이고, 근거는 그 영상 위치다", async () => {
    let at = { ref: CLIP, offsetMs: 37_800 };
    const { hub, link, change } = relayed(new RecordedRelay(FILE, () => at));
    await link.refresh(TV);
    expect(hub.get(TV)?.readback).toBeUndefined();          // 확인한 순간 전은 모름
    at = { ref: CLIP, offsetMs: 38_300 };
    await link.refresh(TV);
    expect(hub.get(TV)?.readback?.recording).toEqual({ ref: CLIP, offsetMs: 37_867 });
    const fact = observedPower(change() as never)!;
    expect(fact.power).toBe("on");
    const bound: ManualEvidence[] = [];
    const evidence = powerEvidence(fact, "live:boot", () => undefined, (p) => { const e: ManualEvidence = { ...p, medium: "external" }; bound.push(e); return e; });
    expect(evidence).toEqual({ ref: CLIP, offsetMs: 37_867, medium: "external" });
    expect(bound).toEqual([evidence]);
    // 다른 영상을 재생하면 모른다
    at = { ref: "sha256:" + "b".repeat(64), offsetMs: 50_000 };
    await link.refresh(TV);
    expect(hub.get(TV)?.readback).toBeUndefined();
  });

  it("우리 끄기 명령은 그 연결이 받아 그 재생 위치부터 꺼짐으로 읽힌다", async () => {
    let at = { ref: CLIP, offsetMs: 40_000 };
    const relay = new RecordedRelay(FILE, () => at);
    expect(await relay.state(TV)).toMatchObject({ power: "on" });
    at = { ref: CLIP, offsetMs: 100_000 };
    expect(await relay.command("off", TV)).toMatchObject({ ok: true, outcome: "done", power: "off" });
    expect(await relay.state(TV)).toEqual({ power: "off", recording: { ref: CLIP, offsetMs: 100_000 } });
  });

  it("녹화 근거의 tv_on은 수동 원장이 런타임을 비우지 않는다(실시간 근거였다면 다음 영상 관찰에서 비워진다)", () => {
    const run = (tvOn: ManualEvidence) => {
      const store = new ManualLearning(":memory:", "recorded-signal", "home");
      const seen = (signal: ManualObservation["signal"], offsetMs: number, evidence: ManualEvidence = { ref: CLIP, offsetMs, medium: "video" }): ManualObservation =>
        ({ signal, target: signal.startsWith("cup_") || signal === "drinking" ? "cup_1" : TV, actor: "resident", scene: evidence.ref, atMs: 1000 + offsetMs, evidence });
      store.observe(seen("drinking", 20_400), "run");
      store.observe(seen("cup_on_table", 28_400), "run");
      store.observe(seen("cup_left", 37_605), "run");
      store.observe(seen("tv_on", 37_867, tvOn));
      store.observe(seen("watching", 39_605), "run");
      const latest = store.latest().runtime;
      store.close();
      return latest;
    };
    expect(run({ ref: CLIP, offsetMs: 37_867, medium: "external" })).toMatchObject({ cup: { id: "cup_1", left: true }, tv: { power: "on", viewers: "present" } });
    expect(run({ ref: "live:boot", offsetMs: 1_796_216_359_229, medium: "device" }).cup).toBeNull();
  });
});

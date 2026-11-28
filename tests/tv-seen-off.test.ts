// 사용자가 끔은 비전으로 확인한다(사용자 결정 2026-11-28): 리모컨 전원 단추를 배우지 않아도, 카메라 사진이 정한 TV 전원 변화가
// NOONCHI 명령이 아니면 사용자가 바꾼 것이다(기록 줄 data.by resident · Agent Trace 「사용자가 끔」 · TV 습관 셈). NOONCHI가 끈 것은 그대로 눈치다.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryHub } from "../src/devices/hub/memory.js";
import { SignalHub } from "../src/devices/hub/signals.js";
import type { IrPort } from "../src/devices/hub/ir.js";
import { describeDevice } from "../src/devices/mapping.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { deviceRecorder } from "../src/brain/history/recorder.js";
import { tvCheck } from "../src/brain/history/tv-rules.js";
import { cameraBy, wireDeviceTrace } from "../src/server/home/devices.js";
import { HomeTrace } from "../src/server/home/trace.js";

const id = "tv_1";
const attrs = { power: ["on", "off"] };
const spec = { id, label: "거실 TV", room: "living", roomLabel: "거실", twinType: "tv", twinAttrs: attrs, ...describeDevice("tv", attrs)! };
const TOGGLE = "NEC:0004:08";
const hubs: SignalHub[] = [];
afterEach(async () => { for (const h of hubs.splice(0)) await h.stop(); vi.useRealTimers(); });

function rig() {
  vi.useFakeTimers({ now: 100_000 });
  const hub = new SignalHub(new MemoryHub([spec], { [id]: { power: "on" } }));
  hubs.push(hub);
  let rx!: (line: string) => void;
  const open: IrPort = (_port, line) => { rx = line; return { send: () => {}, close: () => {} }; };
  hub.setInfrared({ device: id, port: "COM3", codes: { toggle: TOGGLE }, offBelow: 200, onAbove: 350, holdMs: 600, confirmOnMs: 8000, confirmOffMs: 8000 }, open);
  rx("ready");
  const db = HistoryDb.open(":memory:");
  const record = deviceRecorder(db, () => Date.now());
  for (const s of hub.states()) record(s, { initial: true, label: spec.label, kind: "tv" });
  const trace = new HomeTrace("b:h#1", () => Date.now(), () => {});
  wireDeviceTrace(hub, { trace: () => trace, history: { device: record, write: { add: async () => {} } }, specOf: new Map([[id, { ...spec, kind: "tv" } as never]]), nowMs: () => Date.now(), log: () => {} });
  /** 1초 뒤 찍은 카메라 사진이 그 전원을 분명히 본다. */
  const see = (power: "on" | "off") => {
    vi.advanceTimersByTime(1000);
    const t = Date.now();
    hub.observe(id, { power }, t, { power: { seenAt: t, explicit: true } });
  };
  const powerRows = () => db.list({ kinds: ["device"], limit: 50 }).filter((r) => (r.data as { attr?: string } | null)?.attr === "power");
  return { hub, db, trace, see, rx, powerRows };
}

describe("카메라로 본 TV 전원 변화의 바꾼 쪽", () => {
  it("앞 전원을 알고, 카메라가 본 새 전원으로 바뀌었고, NOONCHI 명령이 아니면 사용자다. 그 밖은 정하지 않는다", () => {
    const free = { power: "off" as const, generation: 2, command_id: null };
    expect(cameraBy("on", "off", "off", free)).toBe("resident");
    expect(cameraBy("off", "on", "on", { ...free, power: "on" })).toBe("resident");
    expect(cameraBy("on", "off", "off", { ...free, command_id: "tv:1" })).toBeNull();
    expect(cameraBy(undefined, "off", "off", free)).toBeNull();
    expect(cameraBy("on", "off", "on", free)).toBeNull();
    expect(cameraBy("on", "on", "on", free)).toBeNull();
    expect(cameraBy("on", "off", "off", undefined)).toBeNull();
  });

  it("리모컨 누름 없이 카메라가 꺼짐을 보면 기록 줄 「거실 TV 꺼짐 · 사용자가 끔」(by resident)과 「가전 상태 변화 · TV → 사용자가 끔」", () => {
    const r = rig();
    r.see("on");
    r.see("off");
    const rows = r.powerRows();
    expect(rows.map((x) => [x.text, (x.data as { by?: string }).by ?? null])).toEqual([["거실 TV 켜짐", null], ["거실 TV 꺼짐 · 사용자가 끔", "resident"]]);
    const change = r.trace.snapshot().rows.filter((x) => x.name === "가전 상태 변화").at(-1)!;
    expect([change.input, change.output]).toEqual(["TV", "사용자가 끔"]);
  });

  it("NOONCHI 명령으로 꺼진 것은 눈치다(「거실 TV 꺼짐 · 눈치가 끔」, command_id)", async () => {
    const r = rig();
    r.see("on");
    const done = r.hub.command(id, { type: "off" }, "tv:1");
    r.rx("sent " + TOGGLE);
    r.see("off");
    expect(await done).toMatchObject({ ok: true });
    const off = r.powerRows().at(-1)!;
    expect([off.text, off.data]).toEqual(["거실 TV 꺼짐 · 눈치가 끔", expect.objectContaining({ by: "noonchi", command_id: "tv:1" })]);
  });

  it("TV 습관 셈은 누름 없이 카메라로 본 사용자 끄기를 따라온 행동으로 센다", () => {
    const r = rig();
    r.see("on");
    r.see("off");
    // 밤 반성(src/brain/history/night.ts)이 TV 꺼짐으로 읽는 줄: 전원 꺼짐이고 바꾼 쪽이 있다
    const offs = r.powerRows().flatMap((x) => {
      const d = x.data as { to?: unknown; by?: "resident" | "noonchi" };
      return d.to === "off" && d.by ? [{ sec: Math.floor(x.at_ms / 1000), by: d.by }] : [];
    });
    expect(offs.map((o) => o.by)).toEqual(["resident"]);
    const end = offs[0]!.sec - 30;
    expect(tvCheck([{ day: "D", start: 0, end: offs[0]!.sec + 100, ends: [end], offs }])).toMatchObject({ n: 1, k: 1 });
  });
});

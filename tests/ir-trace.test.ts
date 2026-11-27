// 누가 TV 전원을 바꿨나(사람이 리모컨으로 · 눈치가): 기록 줄 글과 data.by, Agent Trace 「가전 상태 변화 · 사용자가 끔」.
import { describe, expect, it } from "vitest";
import { PRESS_LINK_MS, PressLink, powerBy, pressLogLine } from "../src/server/home/devices.js";
import { HomeTrace } from "../src/server/home/trace.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { deviceRecorder } from "../src/brain/history/recorder.js";

const stamp = (command_id: string | null) => ({ power: "off" as const, generation: 2, command_id });

describe("누가 TV를 껐나", () => {
  it("우리 명령 도장이 있으면 눈치, 없고 15초 안에 전원 단추를 눌렀으면 사용자, 그 밖은 모름", () => {
    expect(PRESS_LINK_MS).toBe(15_000);
    const now = 100_000;
    expect(powerBy(stamp("tv:3"), null, now)).toBe("noonchi");
    expect(powerBy(stamp(null), now - PRESS_LINK_MS, now)).toBe("resident");
    expect(powerBy(stamp(null), now - PRESS_LINK_MS - 1, now)).toBeNull();
    expect(powerBy(stamp(null), null, now)).toBeNull();
    expect(powerBy(undefined, now, now)).toBeNull();
  });

  it("누름 기억: 그 가전의 전원 단추 누름 뒤 15초 안의 전원 변화만 사용자이고 그 누름 줄을 원인으로 준다. 다른 가전·전원 아닌 단추는 잇지 않는다", () => {
    const link = new PressLink();
    link.pressed({ device: "tv_1", role: "toggle" }, 10_000, "row-1");
    link.pressed({ device: "tv_1", role: null }, 11_000, "row-2");
    expect(link.who("tv_1", stamp(null), 10_000 + PRESS_LINK_MS)).toEqual({ by: "resident", causeId: "row-1", pressMs: PRESS_LINK_MS });
    expect(link.who("tv_1", stamp(null), 10_001 + PRESS_LINK_MS)).toBeNull();
    expect(link.who("tv_2", stamp(null), 10_500)).toBeNull();
    expect(link.who("tv_1", stamp("tv:4"), 10_500)).toEqual({ by: "noonchi" });
  });

  it("누름 → 전원 변화 로그는 TV 전원이 켜짐·꺼짐으로 정해진 변화에만 남긴다(누름이 확인을 멈춰 전원이 모름이 된 변화는 아니다)", () => {
    const who = { by: "resident" as const, pressMs: 1200 };
    expect(pressLogLine(who, "off", "거실 TV")).toBe("리모컨 누름 → 전원 변화 1200ms: 거실 TV");
    expect(pressLogLine(who, "on", "거실 TV")).toBe("리모컨 누름 → 전원 변화 1200ms: 거실 TV");
    expect(pressLogLine({ ...who, pressMs: 0 }, null, "거실 TV")).toBeNull();
    expect(pressLogLine({ ...who, pressMs: 0 }, undefined, "거실 TV")).toBeNull();
    expect(pressLogLine({ by: "noonchi" }, "off", "거실 TV")).toBeNull();
    expect(pressLogLine(null, "off", "거실 TV")).toBeNull();
  });

  it("기록 줄은 누가를 싣고 글을 가른다(사용자는 리모컨을 누름, 눈치는 끔·켬)", () => {
    const db = HistoryDb.open(":memory:");
    try {
      const rec = deviceRecorder(db, () => 1);
      const s = (power: string, at: string) => ({ id: "tv_1", online: true, twin: { power }, updatedAt: at } as never);
      rec(s("on", "2026-11-27T10:00:00Z"), { initial: true, label: "거실 TV", kind: "tv" });
      rec(s("off", "2026-11-27T10:01:00Z"), { label: "거실 TV", kind: "tv", by: "resident" });
      rec(s("on", "2026-11-27T10:02:00Z"), { label: "거실 TV", kind: "tv", by: "noonchi", commandId: "tv:2" });
      rec(s("off", "2026-11-27T10:03:00Z"), { label: "거실 TV", kind: "tv", by: "noonchi", commandId: "tv:3" });
      rec(s("on", "2026-11-27T10:04:00Z"), { label: "거실 TV", kind: "tv" });
      const rows = db.list({ kinds: ["device"], limit: 10 });
      expect(rows.map((r) => r.text)).toEqual(["거실 TV 꺼짐 · 사용자가 리모컨을 누름", "거실 TV 켜짐 · 눈치가 켬", "거실 TV 꺼짐 · 눈치가 끔", "거실 TV 켜짐"]);
      expect(rows[0]!.data).toMatchObject({ attr: "power", to: "off", by: "resident" });
      expect(rows[2]!.data).toMatchObject({ attr: "power", to: "off", by: "noonchi", command_id: "tv:3" });
      expect(rows[3]!.data).not.toHaveProperty("by");
    } finally {
      db.close();
    }
  });

  it("트레이스: 리모컨 누름 줄에 이어 「가전 상태 변화 · TV → 사용자가 끔」, 다시 켜면 「사용자가 켬」", () => {
    const t = new HomeTrace("e", () => 1, () => {});
    const press = t.remote({ kind: "pressed", device: "tv_1", remote: "r_0000000a", button: "b_00000008", role: "toggle", at_ms: 1, command_id: null }, "tv");
    t.device({ id: "tv_1", online: true, twin: { power: "on" }, updatedAt: "x" } as never, "tv", true);
    t.device({ id: "tv_1", online: true, twin: { power: "off" }, updatedAt: "y" } as never, "tv", false, undefined, { by: "resident", causeId: press?.id });
    const row = t.snapshot().rows.at(-1)!;
    expect([row.name, row.input, row.output, row.cause_id]).toEqual(["가전 상태 변화", "TV", "사용자가 끔", press!.id]);
    t.device({ id: "tv_1", online: true, twin: { power: "on" }, updatedAt: "z" } as never, "tv", false, undefined, { by: "resident" });
    expect(t.snapshot().rows.at(-1)!.output).toBe("사용자가 켬");
  });
});

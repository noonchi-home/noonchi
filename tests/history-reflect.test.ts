// 기억 판본(src/brain/history/reflect.ts): 그날 쓰는 판본 고르기·고정, seed 판본 올리기, 옛 모양 기억이면 새 seed로 다시 시작.
import { describe, expect, it } from "vitest";
import { CUP_FSM_MEMORY } from "../src/brain/decision.js";
import { HistoryDb } from "../src/brain/history/db.js";
import { memoryForDay } from "../src/brain/history/reflect.js";

describe("기억 판본", () => {
  it("그날 첫 판단이 판본을 정해 고정한다. 판본이 없으면 컵 FSM 기억을 1판으로 저장한다", () => {
    const db = HistoryDb.open(":memory:");
    expect(memoryForDay(db, "2026-11-07")).toEqual({ memory: CUP_FSM_MEMORY, kind: "fsm", version: 1 });
    expect(db.pinnedMemory("2026-11-07")).toBe(1);
    expect(memoryForDay(db, "2026-11-07").version).toBe(1);
    expect(db.memoryVersion(1)).toMatchObject({ version: 1, kind: "fsm", appliesDay: null });
    const v2 = db.saveMemory({ kind: "fsm", memory: { ...CUP_FSM_MEMORY, initial_state: "left_cup" }, day: "2026-11-07", appliesDay: "2026-11-08", source: "reflection" });
    expect(v2).toBe(2);
    expect(memoryForDay(db, "2026-11-07").version).toBe(1); // 고정한 날은 그대로
    expect(db.memoryFor("2026-11-08")).toMatchObject({ version: 2, appliesDay: "2026-11-08" });
    db.pinMemory("2026-11-07", 2); // 이미 고정한 날은 바꾸지 않는다
    expect(db.pinnedMemory("2026-11-07")).toBe(1);
  });
});

describe("seed 판본 올리기", () => {
  // 예전 코드가 저장한 seed(상태 둘, 채워 주기·그대로 두기 규칙 없음)
  const OLD_SEED = {
    initial_state: "drinking",
    states: [
      { id: "drinking", description: "사용자가 식탁에서 컵으로 음료를 마시는 중이라 컵은 사용 중이다.", rules: [], next: [{ to: "left_cup", on: "사용자가 컵을 식탁에 내려놓고 자리를 떠나 보이지 않는다." }] },
      { id: "left_cup", description: "사용자가 컵을 식탁에 두고 자리를 비웠다.", rules: [{ trigger: "빈 컵", action: "컵 치우기" }], next: [{ to: "drinking", on: "사용자가 돌아와 컵을 다시 든다." }] },
    ],
  };

  it("판본 조회는 출처(source)를 돌려준다", () => {
    const db = HistoryDb.open(":memory:");
    db.saveMemory({ kind: "fsm", memory: OLD_SEED, day: null, appliesDay: null, source: "seed" });
    db.saveMemory({ kind: "fsm", memory: OLD_SEED, day: "2026-11-07", appliesDay: "2026-11-08", source: "reflection" });
    expect(db.memoryVersion(1)?.source).toBe("seed");
    expect(db.memoryFor("2026-11-07")?.source).toBe("seed");
    expect(db.memoryFor("2026-11-08")?.source).toBe("reflection");
  });

  it("옛 seed만 있는 DB는 새 seed 판본을 받는다. 이미 옛 seed로 고정한 날도 새 판본으로 다시 고정하고, 그 뒤에는 더 올리지 않는다", () => {
    const db = HistoryDb.open(":memory:");
    expect(db.saveMemory({ kind: "fsm", memory: OLD_SEED, day: null, appliesDay: null, source: "seed" })).toBe(1);
    db.pinMemory("2026-11-12", 1);
    // 아직 고정하지 않은 날
    expect(memoryForDay(db, "2026-11-13")).toEqual({ memory: CUP_FSM_MEMORY, kind: "fsm", version: 2 });
    expect(db.memoryVersion(2)).toMatchObject({ source: "seed", appliesDay: null, memory: CUP_FSM_MEMORY });
    expect(db.pinnedMemory("2026-11-13")).toBe(2);
    // 옛 seed로 고정했던 날
    expect(memoryForDay(db, "2026-11-12")).toEqual({ memory: CUP_FSM_MEMORY, kind: "fsm", version: 2 });
    expect(db.pinnedMemory("2026-11-12")).toBe(2);
    expect(memoryForDay(db, "2026-11-13").version).toBe(2);
    expect(memoryForDay(db, "2026-11-14").version).toBe(2);
    expect(db.memoryVersion(3)).toBeNull();
  });

  it("지금 seed와 같은 seed는 올리지 않는다", () => {
    const db = HistoryDb.open(":memory:");
    expect(memoryForDay(db, "2026-11-13").version).toBe(1);
    expect(memoryForDay(db, "2026-11-13").version).toBe(1);
    expect(memoryForDay(db, "2026-11-14").version).toBe(1);
    expect(db.memoryVersion(2)).toBeNull();
  });
});

describe("옛 모양 기억", () => {
  const OLD = { initial_state: "drinking", states: [{ id: "drinking", description: "먹는 중", rules: [{ trigger: "컵이 빈다.", action: "컵에 물 채워 주기" }], next: [] }] };
  it("그날 판본이 옛 모양이면 옮기지 않고 새 seed 판본을 올려 쓰고 로그에 한 줄 남긴다", () => {
    const db = HistoryDb.open(":memory:");
    const old = db.saveMemory({ kind: "fsm", memory: OLD, day: "2026-11-18", appliesDay: "2026-11-19", source: "reflection" });
    const lines: string[] = [];
    const m = memoryForDay(db, "2026-11-19", { log: (l) => lines.push(l) });
    expect(m.version).toBeGreaterThan(old);
    expect(m.memory).toEqual(CUP_FSM_MEMORY);
    expect(lines).toEqual([`옛 모양 기억 ${old}판이라 새 seed로 다시 시작해요`]);
    expect(memoryForDay(db, "2026-11-19").version).toBe(m.version);
  });
});

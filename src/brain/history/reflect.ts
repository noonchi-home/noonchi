// 기억 판본(그날 쓰는 판본 고르기·고정, 옛 모양 기억이면 새 seed로 다시 시작). 새 판본은 다음 날부터 쓴다.
import { CUP_FSM_MEMORY, isOldFsm, validateMemory, type DecisionMemory } from "../decision.js";
import type { HistoryDb } from "./db.js";
import { MEMORY_TEXT } from "./labels.js";

export interface DayMemory { memory: DecisionMemory; kind: "list" | "fsm"; version: number }

/** 그날 고정한 판본. 없으면 그날 쓸 수 있는 가장 새 판본을 고정하고, 판본이 하나도 없으면 컵 FSM 기억을 seed로 저장한다.
 *  seed 판본 올리기: 그날 쓸 판본이 seed인데 내용이 지금 코드의 seed(CUP_FSM_MEMORY)와 다르고(JSON 글 비교) DB에서 가장 새 판본도 seed면,
 *  지금 seed 판본(가장 새 판본이 이미 그것이면 그 판본, 아니면 새로 저장)을 그날에 다시 고정한다.
 *  가장 새 판본이 반성 판본(또는 합성 기록)이면 건드리지 않는다: seed는 seed 뒤에만 올리므로 새 seed가 반성 판본을 덮지 않는다.
 *  옛 모양 기억(상태 안 rules, isOldFsm)은 옮기지 않는다: 새 seed 판본으로 다시 시작하고(가장 새 판본이 이미 지금 seed면 그 판본) log에 한 줄 남긴다(2026-11-18 사용자 답). */
export function memoryForDay(db: HistoryDb, day: string, o: { log?: (line: string) => void } = {}): DayMemory {
  return dayMemory(db, day, o);
}

/** 읽기 전용 연결로 memoryForDay를 미리 본다(같은 골라내기, 쓰지 않는다). 쓰기(seed 저장·날 고정)가 필요하면 write가 참이고 저장할 seed 판본은 다음 번호로 본다.
 *  서버 메인 스레드가 쓴다: 쓰기는 기록 작업 스레드가 memoryForDay로 한다(그사이 다른 판본이 저장되지 않았으면 같은 판본이다). */
export function previewDayMemory(db: HistoryDb, day: string, o: { log?: (line: string) => void } = {}): { memory: DayMemory; write: boolean } {
  let write = false;
  const view: MemoryStore = {
    pinnedMemory: (d) => db.pinnedMemory(d), memoryVersion: (v) => db.memoryVersion(v), memoryFor: (d) => db.memoryFor(d), latestMemoryVersion: () => db.latestMemoryVersion(),
    saveMemory: () => { write = true; return db.nextMemoryVersion(); },
    pinMemory: () => { write = true; },
  };
  return { memory: dayMemory(view, day, o), write };
}

type MemoryStore = Pick<HistoryDb, "pinnedMemory" | "memoryVersion" | "memoryFor" | "latestMemoryVersion" | "saveMemory" | "pinMemory">;

/** 반성이 읽는 그날 기억: 고정·저장하지 않는다. 그날 고정 판본 → 그날 쓸 판본 → 지금 seed 차례(dayMemory와 같은 골라내기). */
export function readDayMemory(db: HistoryDb, day: string): { memory: DecisionMemory; kind: "list" | "fsm" } {
  const pinned = db.pinnedMemory(day);
  const m = pinned !== null ? db.memoryVersion(pinned) : db.memoryFor(day);
  if (!m) return { memory: CUP_FSM_MEMORY, kind: "fsm" };
  // 옛 모양 기억은 읽지 않는다(새 seed로 반성한다)
  if (m.kind === "fsm" && isOldFsm(m.memory)) return { memory: CUP_FSM_MEMORY, kind: "fsm" };
  const seed = JSON.stringify(CUP_FSM_MEMORY);
  if (m.source === "seed" && JSON.stringify(m.memory) !== seed && db.memoryVersion(db.latestMemoryVersion() ?? m.version)?.source === "seed") {
    return { memory: CUP_FSM_MEMORY, kind: "fsm" };
  }
  return { memory: validateMemory(m.memory, m.kind), kind: m.kind };
}

function dayMemory(db: MemoryStore, day: string, o: { log?: (line: string) => void }): DayMemory {
  const pinned = db.pinnedMemory(day);
  const m = pinned !== null ? db.memoryVersion(pinned) : db.memoryFor(day);
  const seed = JSON.stringify(CUP_FSM_MEMORY);
  if (m && m.kind === "fsm" && isOldFsm(m.memory)) {
    const latest = db.memoryVersion(db.latestMemoryVersion() ?? m.version);
    const version = latest && latest.source === "seed" && JSON.stringify(latest.memory) === seed
      ? latest.version : db.saveMemory({ kind: "fsm", memory: CUP_FSM_MEMORY, day: null, appliesDay: null, source: "seed" });
    db.pinMemory(day, version, true);
    o.log?.(MEMORY_TEXT.restart(m.version));
    return { memory: CUP_FSM_MEMORY, kind: "fsm", version };
  }
  if (m && m.source === "seed" && JSON.stringify(m.memory) !== seed) {
    const latest = db.memoryVersion(db.latestMemoryVersion() ?? m.version);
    if (latest?.source === "seed") {
      const version = JSON.stringify(latest.memory) === seed ? latest.version : db.saveMemory({ kind: "fsm", memory: CUP_FSM_MEMORY, day: null, appliesDay: null, source: "seed" });
      db.pinMemory(day, version, true);
      return { memory: CUP_FSM_MEMORY, kind: "fsm", version };
    }
  }
  if (m) {
    if (pinned === null) db.pinMemory(day, m.version);
    return { memory: validateMemory(m.memory, m.kind), kind: m.kind, version: m.version };
  }
  const version = db.saveMemory({ kind: "fsm", memory: CUP_FSM_MEMORY, day: null, appliesDay: null, source: "seed" });
  db.pinMemory(day, version);
  return { memory: CUP_FSM_MEMORY, kind: "fsm", version };
}

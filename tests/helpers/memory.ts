// 시험 서버를 띄우기 전 그 runtime 기록 DB에 배운 뒤 기억(scripts/learned-memory.ts)을 오늘 판본으로 넣는다. 치우기를 보는 시험이 쓴다.
import { historyTzMinutes } from "../../src/brain/history/db.js";
import { withRuntimeHistory } from "../../src/brain/history/runtime.js";
import { LEARNED_FSM_MEMORY, saveLearned } from "../../scripts/learned-memory.js";
import type { FsmMemory } from "../../src/brain/decision.js";

/** memory(기본 배운 뒤 기억)를 오늘 판본으로 넣는다. */
export function useLearnedMemory(runtimeDir: string, memory: FsmMemory = LEARNED_FSM_MEMORY, offset = historyTzMinutes({})): Promise<number> {
  return withRuntimeHistory(runtimeDir, (db) => saveLearned(db, db.dayOf(Date.now()), memory), { offsetMinutes: offset });
}

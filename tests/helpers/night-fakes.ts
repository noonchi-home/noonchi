// 밤 반성 시험의 가짜 답과 임시 폴더(tests/history-night.test.ts · tests/history-cup-rules.test.ts가 같이 쓴다).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CUP_FSM_MEMORY } from "../../src/brain/decision.js";
import { candidateFsmOf } from "../../src/brain/pam/adopt.js";
import type { CandidateFsm } from "../../src/contract/pam.js";
import type { ChunkView, MarkView } from "./pam.js";

export const LEAVE_ON = "사용자가 먹거나 마시기를 끝내고 다른 일로 넘어간다.";
export const tmp = () => mkdtempSync(join(tmpdir(), "night-"));
/** 후보 FSM: seed 모양 + 마시는 중에서 떠나는 컵 치우기 후보 하나(seed 묻기 화살표와 같은 on). */
export const CANDIDATES_ASK_THEN_CLEAR: CandidateFsm = (() => {
  const c = candidateFsmOf(CUP_FSM_MEMORY);
  c.states.find((s) => s.id === "drinking")!.rules.push({ to: "*", action: "컵 치우기", candidates: [{ on: LEAVE_ON }] });
  return c;
})();
/** 덩어리: 기록 줄마다 한 덩어리. */
export const oneChunkPerLine = (v: ChunkView) => ({ chunks: v.lines.map((l) => ({ start: l.substring(0, 8), end: l.substring(0, 8), text: l.substring(11) })) });
/** 시각 찾기: 물은 후보는 그 시각 줄이 있으면 그 시각, 행동은 사람이 한 때 없음, 안 보인 구간 없음. */
export const markLeaveAt = (time: string) => (v: MarkView) => ({
  candidates: v.candidates.map(([state, candidate]) => ({ state, candidate, times: v.lines.some((l) => l.startsWith(time)) ? [time] : [] })),
  actions: v.actions.map((action) => ({ action, times: [] })), unseen: [],
});

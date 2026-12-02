// 시스템 날 잇기(시연 영상 장면 시험): 날마다 합성 재생을 차례로 돌려 그 기록 줄을 임시 기록 DB의 그날(달력 날 하나)에 옮겨 쓰고,
// 날 끝에 밤 반성을 돌려 다음 날 재생 기억을 그 밤 판본으로 한다. 가짜 PAM은 tests/helpers/night-fakes.ts.
import { join } from "node:path";
import { HistoryDb, addDays } from "../../src/brain/history/db.js";
import { runNight, type NightResult } from "../../src/brain/history/night.js";
import { leaveCompare } from "../../src/server/home/leave.js";
import type { LeaveCompare } from "../../src/contract/leave.js";
import type { FsmMemory } from "../../src/brain/decision.js";
import { pamClientFor, startFakePamLlm } from "./pam.js";
import { CANDIDATES_ASK_THEN_CLEAR, markLeaveAt, oneChunkPerLine, tmp } from "./night-fakes.js";
import { REPLAY_START_MS, replayTraceRows, type ReplayView, type Variant } from "./scenario1-replay.js";

export interface Run { variant: Variant; learning?: boolean }
export interface Chain {
  night(i: number): NightResult & { ok: true };
  memoryAfter(i: number): FsmMemory;
  views: ReplayView[][];
  compare(i: number, j: number): LeaveCompare;
}

const FIRST_DAY = "2026-11-10", HOUR = 3_600_000;

/** 기록 줄 하나를 그날 시각으로 옮긴다: 줄 시각과 컵 사건의 사건 시각(밤 셈이 쓰는 atMs)을 같은 만큼. */
function shifted(h: ReplayView["history"][number], by: number): { atMs: number; data: unknown } {
  const data = h.data as { event?: string; observation?: { atMs: number } } | null;
  if (data?.event === "cup_observation" && data.observation)
    return { atMs: h.at_ms + by, data: { ...data, observation: { ...data.observation, atMs: data.observation.atMs + by } } };
  return { atMs: h.at_ms + by, data: h.data };
}

/** days[i]는 시스템 날 i의 재생들(한 날 안에서는 1시간씩 띄움, 그날 08:00부터). start는 첫 날 기억. */
export async function daysChain(days: Run[][], start: FsmMemory): Promise<Chain> {
  const db = HistoryDb.open(join(tmp(), "noonchi.db"));
  const pam = await startFakePamLlm({ chunk: oneChunkPerLine, reflect: () => CANDIDATES_ASK_THEN_CLEAR, check: () => ({ ok: true, items: [] }), mark: markLeaveAt("08:00:00") });
  const nights: (NightResult & { ok: true })[] = [], memories: FsmMemory[] = [], views: ReplayView[][] = [], dayIds: string[] = [];
  let memory = start;
  try {
    for (const [i, runs] of days.entries()) {
      const day = addDays(FIRST_DAY, i);
      dayIds.push(day);
      const got: ReplayView[] = [];
      for (const [j, run] of runs.entries()) {
        const v = await replayTraceRows(run.variant, { learning: run.learning ?? false, memory });
        const by = Date.parse(`${day}T08:00:00+09:00`) + j * HOUR - v.history[0]!.at_ms;
        for (const h of v.history) {
          const s = shifted(h, by);
          db.add(h.kind, s.atMs, h.text, { ...(h.subject ? { subject: h.subject } : {}), data: s.data });
        }
        // 집 상태 변화 줄: 서버는 World State 변화를 world 줄로 쓰지만(src/server/home/observe.ts) 합성 재생은 World State를 짓지 않는다.
        // 그날 기록과 그 시간 폭(발생 판정의 하루 처음 · 끝)을 사람 상태가 바뀐 때와 재생 끝 줄로 대신 쓴다
        for (const p of v.personStates) db.add("world", REPLAY_START_MS + p.at + by, `사람 상태 ${p.state}`, {});
        db.add("world", v.history.at(-1)!.at_ms + by, "재생 끝", {});
        got.push(v);
      }
      views.push(got);
      const r = await runNight(db, pamClientFor(pam), day, { dir: tmp() });
      if (!r.ok) throw new Error(`반성 실패(${day}): ${r.error}`);
      nights.push(r);
      memory = db.memoryVersion(r.version)!.memory as FsmMemory;
      memories.push(memory);
    }
  } finally {
    await pam.close();
  }
  return { night: (i) => nights[i]!, memoryAfter: (i) => memories[i]!, views, compare: (i, j) => leaveCompare(db, dayIds[i]!, dayIds[j]!) };
}

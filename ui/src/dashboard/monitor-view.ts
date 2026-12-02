import type { ManualDecision, ManualEntry, ManualObservation } from "../../../src/contract/manual-learning.ts";
import type { RobotState } from "../../../src/contract/machines.ts";
import { lastWhere } from "./manual-timeline";

const ENDED = new Set(["done", "failed"]);

/** 로봇이 판단한 행동을 실행하는 동안(로봇 run·move, 그 판단의 계획이 아직 안 끝남) 그 계획을 고른 판단.
 *  실행 기록의 selection.seq 줄이 그 판단을 낸 줄이다. 실행 중이 아니면 null. */
export function runningDecision(entries: readonly ManualEntry[], robot: RobotState["state"] | undefined): ManualDecision | null {
  if (robot !== "run" && robot !== "move") return null;
  const plans = new Map<string, { state: string; seq?: number }>();
  for (const e of entries) {
    const r = e.receipt;
    if (r?.kind !== "execution") continue;
    // 지우고 다시 넣어 마지막으로 바뀐 계획이 맨 뒤에 오게 한다
    plans.delete(r.planId);
    plans.set(r.planId, { state: r.state, seq: r.selection?.seq });
  }
  const open = [...plans.values()].reverse().find(p => !ENDED.has(p.state) && p.seq !== undefined);
  return open ? entries.find(e => e.seq === open.seq)?.runtime.decision ?? null : null;
}

/** 판단 말에 쓸 관찰: 지금 클립 시작(캡처 시각)보다 앞서 기록된 다른 장면의 관찰은 쓰지 않는다. 클립이 없으면(실시간) 마지막 관찰. */
export function clipObservation(entries: readonly ManualEntry[], fromSeq: number, clipStartMs: number | undefined): ManualObservation | undefined {
  return lastWhere(entries, e => e.seq >= fromSeq && !!e.observation && (clipStartMs === undefined || e.atMs >= clipStartMs))?.observation;
}

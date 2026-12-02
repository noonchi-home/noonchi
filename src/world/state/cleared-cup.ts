// 치운 기억: 장면 VLM 답이 컵을 싱크대 안으로 말한 때부터, 그 컵이 식탁에 돌아오거나 손에 들릴 때까지(최대 5분).
// 집 상태 노드가 사진마다 같은 답으로 갱신하고, 다음 장면 질문에 한 줄 글로 붙는다. 녹화 다시 읽기도 같은 함수를 쓴다.
import type { SceneObservation } from "../../contract/observe.js";

/** 컵 사건 창(src/goal/cup.ts CUP_WINDOW_MS)과 같은 5분. */
export const CLEARED_CUP_MS = 300_000;
export interface ClearedCup { since_ms: number; from_table: boolean }
export interface ClearedCupState { tableAt: number | null; cleared: ClearedCup | null }

export function nextClearedCup(state: ClearedCupState, scene: SceneObservation, at: number): ClearedCupState {
  const h = scene.household;
  const cups = new Set((scene.objects ?? []).filter(o => o.cls === "cup").flatMap(o => [o.id, ...(o.det ? [o.det] : [])]));
  const states = (s: string) => scene.observations.some(o => o.state === s && cups.has(o.object_id));
  if (h?.cup_on_dining_table) return { tableAt: at, cleared: null };
  if (states("in_sink")) return { ...state, cleared: state.cleared ?? { since_ms: at, from_table: state.tableAt !== null } };
  if (h?.cup_drinking || states("in_hand")) return { ...state, cleared: null };
  return state;
}

export function activeClearedCup(state: ClearedCupState, now: number): ClearedCup | null {
  const c = state.cleared;
  return c && now >= c.since_ms && now - c.since_ms <= CLEARED_CUP_MS ? c : null;
}

/** photo: the question also carries the photo captured at since_ms. */
export function clearedCupLine(c: ClearedCup, now: number, photo = false): string {
  const seconds = Math.round((now - c.since_ms) / 1000);
  return (c.from_table ? `A cup that had been on the dining table was put in the kitchen sink ${seconds} s ago.`
    : `A cup has been in the kitchen sink for ${seconds} s.`) + (photo ? ` The photo captured_at_ms=${c.since_ms} shows it in the sink.` : "");
}

/** The question's photos plus the remembered sink photo, oldest first, each once. */
export function withClearedPhoto<T>(photos: readonly T[], photo: T | undefined, at: (p: T) => number): T[] {
  if (photo === undefined || photos.some(p => at(p) === at(photo))) return [...photos];
  return [...photos, photo].sort((a, b) => at(a) - at(b));
}

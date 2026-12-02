// 반성 하나 읽기(GET /api/reflection/:day): 밤 반성 화면이 단계마다 쓰는 자료. 읽기만 한다.
// 채택 검사가 없어 후보마다 발생 판정(moments)만 싣는다. 예전 기록의 검사 숫자 칸(n·k·비율·통과·p0·base_rate·p_value), 모델이 쓴 글(덩어리 text, 후보 사건 on·when, 거절 까닭, 기록 줄 글, 새 상태 설명)은 싣지 않는다.
import type { CheckMoment, DropReason, FsmGraphData, HabitRuleId, ReflectionCheck, ReflectionDetail } from "../../contract/reflection.js";
import { CUP_FSM_MEMORY, type FsmMemory } from "../decision.js";
import type { HistoryDb } from "./db.js";

type SavedCheck = { state: string; to?: string; action: string; moments?: CheckMoment[]; rule?: HabitRuleId };
type Saved = {
  ok?: boolean; applies_day?: string | null; rejected?: string | null;
  chunks?: ReflectionDetail["chunks"]; did?: ReflectionDetail["did"];
  learned?: { from: string; to: string; on: string; when: string | null; action: string }[];
  dropped?: { from: string; to: string; action: string; reason: DropReason; seen?: number; fired?: number }[];
  checks?: SavedCheck[];
};

/** 같은 (출발 상태, 도착, 행동, 규칙) 후보는 하나로 묶고 발생을 합친다(같은 날·시각 발생은 앞의 것 하나). 화면은 후보 사건 글을 보이지 않아 같은 줄이 되풀이된다.
 *  규칙(코드가 정한 습관)이 다르면 같은 화살표 자리여도 따로 둔다. */
function grouped(checks: readonly SavedCheck[]): { state: string; to: string | null; action: string; rule?: HabitRuleId; moments: CheckMoment[] }[] {
  const out = new Map<string, { state: string; to: string | null; action: string; rule?: HabitRuleId; moments: CheckMoment[] }>();
  for (const c of checks) {
    const key = JSON.stringify([c.state, c.to ?? null, c.action, c.rule ?? null]);
    const was = out.get(key) ?? out.set(key, { state: c.state, to: c.to ?? null, action: c.action, ...(c.rule ? { rule: c.rule } : {}), moments: [] }).get(key)!;
    const seen = new Set(was.moments.map((m) => `${m.day} ${m.at}`));
    for (const m of c.moments ?? []) if (!seen.has(`${m.day} ${m.at}`)) { seen.add(`${m.day} ${m.at}`); was.moments.push(m); }
  }
  return [...out.values()];
}

/** FSM 그림 자료: 상태 id(기억 차례)와 화살표(출발·도착·행동). 사건·조건 글과 상태 설명은 싣지 않는다. */
const graphOf = (m: FsmMemory): FsmGraphData => ({
  states: m.states.map((s) => s.id),
  edges: m.states.flatMap((s) => s.next.map((e) => ({ from: s.id, to: e.to, action: e.action ?? null }))),
});

export function reflectionDetail(db: HistoryDb, day: string): ReflectionDetail {
  const row = db.list({ kinds: ["reflection"], latest: true, limit: 200 }).reverse().find((r) => (r.data as { day?: string } | null)?.day === day) ?? null;
  const night = db.night(day);
  const data = ((night?.result ?? row?.data) ?? {}) as Saved;
  const pinned = db.pinnedMemory(day) ?? db.memoryFor(day)?.version ?? null;
  const memory = (pinned === null ? undefined : db.memoryVersion(pinned)?.memory as FsmMemory | undefined) ?? CUP_FSM_MEMORY;
  const next = night ? db.memoryVersion(night.robot)?.memory as FsmMemory | undefined : undefined;
  const old = (e: { from: string; on: string; when: string | null }) =>
    memory.states.find((s) => s.id === e.from)?.next.find((x) => x.on === e.on && (x.when ?? null) === e.when) ?? null;
  const checks: ReflectionCheck[] = grouped(data.checks ?? []).map((c) => ({ ...c, today: c.moments.some((m) => m.day === day) }));
  const dropped = [...new Map((data.dropped ?? []).map((x) => [JSON.stringify([x.from, x.to, x.action, x.reason]), x])).values()];
  return {
    ok: true, day,
    state: night ? "done" : row ? (data.ok ? "done" : "failed") : "none",
    rejected: !!data.rejected,
    at_ms: row?.at_ms ?? null,
    before: pinned === null ? null : { version: pinned },
    after: night && data.applies_day ? { version: night.robot, applies_day: data.applies_day } : null,
    graph: graphOf(memory),
    after_graph: next ? graphOf(next) : null,
    chunks: (data.chunks ?? []).map(({ start, end, state, room }) => ({ start, end, state, room })),
    did: (data.did ?? []).map(({ action, at, via }) => ({ action, at, via })),
    candidates: checks.map(({ state, to, action }) => ({ state, to, action })),
    dropped: dropped.map(({ from, to, action, reason, seen, fired }) => ({ from, to, action, reason, seen: seen ?? null, fired: fired ?? null })),
    checks,
    learned: (data.learned ?? []).map((e) => { const was = old(e); return { from: e.from, to: e.to, action: e.action, was: was?.action ?? null, was_to: was?.to ?? null }; }),
    skipped_to: db.skips().find((s) => s.from === day)?.to ?? null,
  };
}

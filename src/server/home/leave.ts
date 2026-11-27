// 판단 비교(촬영 전 확인 · 화면 「판단 비교」): 그날 첫 컵 떠남 뒤 첫 선택과 쓴 기억 판본, 두 날 사이 반성이 더한 반례 관찰.
// 촬영 전 TV 확인: 그 시스템 날 TV 전원 기록 줄마다 바꾼 쪽. 기록 DB 읽기만 하고 모델 글 · 화살표 글은 싣지 않는다.
import { cupRuleOf, reflectionDetail, type HistoryDb } from "../../brain/index.js";
import { ASK_ACTION } from "../../act/tasks.js";
import type { LeaveChoice, LeaveCompare, LeaveFirst, TvCheck, TvPowerRow } from "../../contract/leave.js";

/** 첫 선택으로 보는 판단 · 목표 줄의 창: 컵 떠남 2초 전부터 15초 뒤까지. */
const BEFORE_MS = 2000;
const AFTER_MS = 15_000;
const CLEAR = "컵 치우기";

type Fsm = { from: string | null; to: string | null; on: string | null; action: string | null; next_index: number };
type DecisionData = { fsm?: Fsm | null; goal?: true; action?: string | null; memory_version?: number; status?: string } | null;

/** 그 판본 기억에서 마시는 중 → 컵 치우기 화살표의 컵 습관 규칙(목표가 고른 판단은 화살표가 없어 판본으로 찾는다). 없으면 null. */
function goalRule(db: HistoryDb, version: number): LeaveChoice["rule"] {
  const memory = db.memoryVersion(version)?.memory as { states?: { id: string; next: { to: string; on: string; action?: string }[] }[] } | undefined;
  const edge = memory?.states?.find((s) => s.id === "drinking")?.next.find((e) => e.action === CLEAR);
  return edge ? cupRuleOf("drinking", { to: edge.to, on: edge.on, action: edge.action ?? null }) : null;
}

/** 그날(시스템 날) 첫 cup_left 뒤 첫 선택. 컵 떠남이 없으면 null. */
export function leaveChoice(db: HistoryDb, day: string): LeaveChoice | null {
  const events = db.cupEvents(day, day);
  const left = events.filter((e) => e.kind === "cup_left").sort((a, b) => a.atMs - b.atMs)[0];
  if (!left) return null;
  const rows = db.list({ since: left.atMs - BEFORE_MS, until: left.atMs + AFTER_MS, kinds: ["decision", "goal"], limit: 500 });
  let first: LeaveFirst = "none";
  let rule: LeaveChoice["rule"] = null;
  let version: number | null = null;
  for (const r of rows) {
    const d = r.data as DecisionData;
    if (r.kind === "goal") {
      // 판단 없이 미리 세운 목표가 확인 중이 됨: 다음 활동 관찰(사용 뒤 정리 규칙). 판본은 그날 고정한 판본, 없으면 그날 쓸 수 있는 판본
      if (d?.status === "checking") { first = "observe"; rule = "cup_after_next"; version = db.pinnedMemory(day) ?? db.memoryFor(day)?.version ?? null; break; }
      continue;
    }
    // 미리 세운 목표의 트리거로 본 화살표 없는 답(goal): 줄 글이 컵 치우기면 컵 정리 시작. 규칙은 그 판본의 마시는 중 컵 치우기 화살표
    if (d?.goal && r.text === CLEAR) {
      first = "clear";
      version = d.memory_version ?? null;
      rule = version === null ? null : goalRule(db, version);
      break;
    }
    const f = d?.fsm;
    // 같은 상태로 가는 화살표(마시는 중 → 마시는 중 물 채우기)는 떠난 뒤 선택이 아니다
    if (!f || f.from !== "drinking" || f.next_index < 0 || f.to === f.from) continue;
    rule = cupRuleOf(f.from, f);
    first = f.action === CLEAR ? "clear" : rule === "cup_after_next" ? "observe" : f.action === ASK_ACTION ? "ask" : "none";
    version = d?.memory_version ?? null;
    break;
  }
  const after = events.filter((e) => e.kind !== "cup_left" && e.atMs > left.atMs).sort((a, b) => a.atMs - b.atMs);
  const missed = after.find((e) => e.kind === "missed");
  const next = after[0];
  const outcome: LeaveChoice["outcome"] = missed ? "missed" : !next ? null : next.kind === "put_away" ? (next.by === "resident" ? "put_away" : "assistance") : next.kind === "cup_left" ? null : next.kind;
  return { day, at_ms: left.atMs, first, rule, version, since_day: version === null ? null : db.memoryVersion(version)?.appliesDay ?? null, outcome };
}

/** 컵 떠남이 있는 시스템 날(차례). */
function leaveDays(db: HistoryDb, to: string): string[] {
  return db.daysUpTo(to, ["household"]).filter((d) => db.cupEvents(d, d).some((e) => e.kind === "cup_left"));
}

/** 두 날(from 없으면 to 전 날 가운데 첫 선택이 컵 정리 시작인 가장 늦은 날)의 첫 선택과 from부터 to 전날까지 반성이 더한 반례 관찰. */
export function leaveCompare(db: HistoryDb, from: string | null, to: string): LeaveCompare {
  const days = leaveDays(db, to);
  const start = from ?? [...days].reverse().find((d) => d < to && leaveChoice(db, d)?.first === "clear") ?? null;
  const a = start ? leaveChoice(db, start) : null;
  const b = leaveChoice(db, to);
  const seen = new Set<string>();
  const added: LeaveCompare["added"] = [];
  if (start) {
    for (const d of db.daysUpTo(to, ["reflection", "household"]).filter((x) => x >= start && x < to)) {
      for (const c of reflectionDetail(db, d).checks) {
        if (!c.rule?.startsWith("cup_")) continue;
        for (const m of c.moments) {
          const key = `${m.day} ${m.at}`;
          if ((m.outcome === "reused" || m.outcome === "missed") && !seen.has(key)) { seen.add(key); added.push({ day: m.day, at: m.at, outcome: m.outcome }); }
        }
      }
    }
  }
  added.sort((x, y) => `${x.day} ${x.at}`.localeCompare(`${y.day} ${y.at}`));
  return { ok: true, from: a, to: b, added, changed_on: a?.since_day && b?.since_day && a.since_day !== b.since_day ? b.since_day : null, days };
}

/** 그 시스템 날 TV(tvIds) 전원 기록 줄. 바꾼 쪽: 사용자(by resident) · TV 규칙(명령 id tv:…) · FSM 판단 계획(plan:…) · 모름. */
export function tvCheck(db: HistoryDb, day: string, tvIds: readonly string[]): TvCheck {
  const rows: TvPowerRow[] = db.list({ day, kinds: ["device"], limit: 5000 }).flatMap((r) => {
    const d = r.data as { attr?: string; to?: unknown; by?: string; command_id?: string } | null;
    if (!r.subject || !tvIds.includes(r.subject) || d?.attr !== "power") return [];
    const command = d.command_id ?? null;
    const by = d.by === "resident" ? "resident" : command?.startsWith("tv:") ? "tv_rule" : command?.startsWith("plan:") ? "plan" : "unknown";
    return [{ at_ms: r.at_ms, device: r.subject, power: d.to === "on" || d.to === "off" ? d.to : null, by, command_id: command }];
  });
  return { ok: true, day, rows: rows.sort((x, y) => x.at_ms - y.at_ms) };
}

// 기록 DB: 메모리 표(src/store/tables.ts) 위의 기록과 Neo4j 저장(src/store/graph.ts).
// 서버가 시작할 때 그 런타임(scope)의 기록을 Neo4j에서 불러오고(HistoryDb.load), 읽기는 메모리에서 바로 한다.
// 서버의 쓰기는 GraphWriter(src/record/graph-writer.ts)가 Neo4j 커밋 뒤에 메모리에 적용한다. 직접 쓰기(스크립트)는 커밋마다 차례대로 저장하고 flush가 기다린다.
// events 한 시간축 기록, memories 기억 판본, photos 디스크에 둔 사진(사진 찍기·시험 자료), meta 설정 값,
// bus_seen 기록 노드가 처리한 메시지(다시 와도 한 번만 쓰기, 그 기동 동안만 필요해 저장하지 않는다), device_last 가전마다 지난 값.
import { CupAnswers } from "./cup-answer.js";
import type { DecisionRow, HistoryKind, HistoryRow } from "../../contract/history.js";
import type { AssistanceOutcome } from "../../contract/assistance-outcome.js";
import type { BeerEvent, BeerRule } from "../../contract/beer.js";
import type { CupEvent } from "../../contract/cup.js";
import type { TvHabitEvent } from "../../contract/tv-habit.js";
import { interventionChanges, type CurrentIntervention, type HabitContext, type Intervention, type InterventionPreference } from "./intervention.js";
import { Tables, type Change, type Row } from "../../store/tables.js";
import { loadTables, Persister, type TableSpec } from "../../store/persist.js";
import type { GraphStore } from "../../store/graph.js";

export type { DecisionRow, HistoryKind, HistoryRow } from "../../contract/history.js";

/** 기록 종류 전부(GET /api/history의 kinds 검사). */
export const HISTORY_KINDS: readonly HistoryKind[] = [
  "device", "detection", "vlm", "yolo", "world", "pam_text", "mode", "decision", "plan", "execution", "reflection", "feedback", "photo", "link", "trigger", "look", "thought", "service", "bus_gap", "goal", "planner", "person", "robot", "manager", "household", "help", "assistance_outcome", "userfsm",
];

/** 표와 Neo4j 라벨. bus_seen은 저장하지 않는다(기동마다 지운다). */
export const HISTORY_SPECS: readonly TableSpec[] = [
  { table: "meta", label: "Meta" },
  { table: "events", label: "Event" },
  { table: "memories", label: "Memory" },
  { table: "photos", label: "Photo" },
  { table: "photo_deletions", label: "PhotoDeletion" },
  { table: "device_last", label: "DeviceLast" },
  { table: "assistance_seen", label: "AssistanceSeen" },
  { table: "beer_rules", label: "BeerRules" },
  { table: "assistance_nights", label: "AssistanceNight" },
  { table: "intervention_preferences", label: "InterventionPreference" },
  { table: "intervention_policy", label: "InterventionPolicy" },
  { table: "cup_answers", label: "CupAnswer" },
  { table: "day_skips", label: "DaySkip" },
];
const TABLES = [...HISTORY_SPECS.map((s) => s.table), "bus_seen"];
const SAVED = new Set(HISTORY_SPECS.map((s) => s.table));
/** 저장할 바뀜만(bus_seen 뺌). */
export const savedChanges = (changes: readonly Change[]): Change[] => changes.filter((c) => SAVED.has(c.table));

/** 기록 날짜의 시간대(분). HISTORY_TZ_MINUTES(기본 540 = 서울). -720~840 사이 정수가 아니면 시작을 막는다. */
export function historyTzMinutes(env: Record<string, string | undefined>): number {
  const raw = env.HISTORY_TZ_MINUTES?.trim();
  if (!raw) return 540;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < -720 || v > 840) throw new Error(`HISTORY_TZ_MINUTES=${raw}: -720~840 사이 정수(분)여야 합니다`);
  return v;
}

/** 날짜 글 계산(YYYY-MM-DD에 n일). 넘긴 날도 하루씩 이어진 글이다. */
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 넘김을 빼고 본 달력 날짜(기록 시간대). */
export const calendarDay = (ms: number, offsetMinutes: number): string => new Date(ms + offsetMinutes * 60_000).toISOString().slice(0, 10);
/** 그날까지 days일(그날 포함) 창: 첫날 시작 ~ 그날 끝 바로 전(ms). 넘긴 날도 맞다. */
export function dayWindow(db: Pick<HistoryDb, "rangeOf">, day: string, days: number): { since: number; until: number } {
  return { since: db.rangeOf(addDays(day, -(days - 1))).start, until: db.rangeOf(day).end - 1 };
}
/** 하루 넘김 한 번(「하루 마치기」, src/server/finish-day.ts). */
export interface DaySkip { atMs: number; from: string; to: string }

/** latest면 조건에 맞는 마지막 limit줄(시각 순으로 돌려줌). 아니면 처음부터 limit줄. */
export interface HistoryQuery { since?: number; until?: number; kinds?: HistoryKind[]; day?: string; limit?: number; latest?: boolean }

/** 기록 노드가 처리한 메시지 하나: 토픽·그룹·봉투 열쇠·메시지 식별자(msgId)·기동. */
export interface SeenKey { topic: string; group: string; key: string; msg: string; boot: string }

/** 디스크에 둔 사진: photo 폰 사진 찍기, dataset DATASET_COLLECT=1일 때의 시험 자료. */
export interface StoredPhoto { id: string; atMs: number; path: string; origin: "photo" | "dataset" }

/** 기억 판본 하나. appliesDay는 쓰기 시작하는 날(seed는 null). */
export type MemorySource = "seed" | "reflection" | "synthetic";
/** 기억 종류: 실행 기억(list·fsm, 판단이 판단에 보내는 것)과 후보 판본(fsm_candidates, 반성이 낸 후보 FSM. 다음 밤 반성 입력으로만 읽는다). */
export type MemoryKind = "list" | "fsm" | "fsm_candidates";
/** 실행 기억 판본 하나. day: 그 판본을 만든 반성의 날(seed는 null). */
export interface MemoryVersion { version: number; kind: "list" | "fsm"; memory: unknown; appliesDay: string | null; source: MemorySource; day: string | null }
/** 후보 판본 하나(fsm_candidates). */
export interface CandidateVersion { version: number; kind: "fsm_candidates"; memory: unknown; appliesDay: string | null; source: MemorySource; day: string | null }

/** household 줄 고르기(src/server/home/node-deliveries.ts): 세션 · 집 · 사건 종류, id 뒤, 시각 · seq 까지, id 차례. */
export interface HouseholdQuery { session: string; home: string; event: string; afterId: number; untilMs?: number; maxSeq?: number; limit: number }

type EventRow = { id: number; at_ms: number; day: string; kind: HistoryKind; subject: string | null; text: string; data: unknown };
type MemoryRow = { version: number; created_ms: number; day: string | null; applies_day: string | null; kind: MemoryKind; memory: unknown; source: MemorySource };

const clone = <T>(v: T): T => (v === null || typeof v !== "object" ? v : structuredClone(v));
/** JSON으로 저장되는 값(undefined · 함수 빼기, Date는 글). */
const json = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)) as unknown);
const tuple = (...parts: (string | number | null)[]): string => JSON.stringify(parts);
const dataOf = (r: EventRow): Record<string, unknown> => (r.data && typeof r.data === "object" ? r.data as Record<string, unknown> : {});
const byTime = (a: EventRow, b: EventRow) => a.at_ms - b.at_ms || a.id - b.id;
const toRow = (r: EventRow): HistoryRow => ({ id: r.id, at_ms: r.at_ms, day: r.day, kind: r.kind, subject: r.subject, text: r.text, data: clone(r.data) });
const memoryOut = <T extends MemoryVersion | CandidateVersion>(r: MemoryRow): T =>
  ({ version: r.version, kind: r.kind, memory: clone(r.memory), appliesDay: r.applies_day, source: r.source, day: r.day }) as T;
const isExec = (r: MemoryRow) => r.kind !== "fsm_candidates";

/** events 색인: 시각 차례 배열, 날 · 종류 · subject마다 줄 묶음. 표가 바뀔 때마다(되돌리기 포함) 맞춘다. */
class EventIndex {
  readonly order: EventRow[] = [];
  readonly byDay = new Map<string, Set<EventRow>>();
  readonly byKind = new Map<string, Set<EventRow>>();
  readonly bySubject = new Map<string, Set<EventRow>>();
  readonly #ids: number[] = [];

  get maxId(): number { return this.#ids.at(-1) ?? 0; }

  #idPos(id: number): number {
    let lo = 0, hi = this.#ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#ids[mid]! < id) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  #pos(r: EventRow): number {
    let lo = 0, hi = this.order.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (byTime(this.order[mid]!, r) < 0) lo = mid + 1; else hi = mid; }
    return lo;
  }
  /** at_ms가 ms 이상인 첫 자리. */
  from(ms: number): number {
    let lo = 0, hi = this.order.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.order[mid]!.at_ms < ms) lo = mid + 1; else hi = mid; }
    return lo;
  }
  static #add(m: Map<string, Set<EventRow>>, k: string, r: EventRow) { let s = m.get(k); if (!s) m.set(k, s = new Set()); s.add(r); }
  static #del(m: Map<string, Set<EventRow>>, k: string, r: EventRow) { const s = m.get(k); if (s) { s.delete(r); if (!s.size) m.delete(k); } }

  change(before: EventRow | undefined, after: EventRow | undefined): void {
    if (before) {
      const i = this.#pos(before);
      if (this.order[i] === before) this.order.splice(i, 1);
      else { const j = this.order.indexOf(before); if (j >= 0) this.order.splice(j, 1); }
      EventIndex.#del(this.byDay, before.day, before);
      EventIndex.#del(this.byKind, before.kind, before);
      if (before.subject !== null) EventIndex.#del(this.bySubject, before.subject, before);
    }
    if (after) {
      const last = this.order[this.order.length - 1];
      if (!last || byTime(last, after) < 0) this.order.push(after); else this.order.splice(this.#pos(after), 0, after);
      EventIndex.#add(this.byDay, after.day, after);
      EventIndex.#add(this.byKind, after.kind, after);
      if (after.subject !== null) EventIndex.#add(this.bySubject, after.subject, after);
    }
    if (before?.id === after?.id) return;
    if (before) this.#ids.splice(this.#idPos(before.id), 1);
    if (after) this.#ids.splice(this.#idPos(after.id), 0, after.id);
  }
}

export class HistoryDb {
  readonly cupAnswers: CupAnswers;
  readonly #ev: EventIndex;
  #closed = false;

  private constructor(readonly tables: Tables, readonly offsetMinutes: number, ev: EventIndex | null, readonly persister: Persister | null) {
    if (ev) this.#ev = ev;
    else {
      this.#ev = new EventIndex();
      const index = this.#ev;
      tables.watch("events", (_k, before, after) => index.change(before as EventRow | undefined, after as EventRow | undefined));
    }
    this.cupAnswers = new CupAnswers(tables);
  }

  /** 저장하지 않는 기록 DB(시험 · 한 번 쓰고 버리는 계산). */
  static memory(offsetMinutes = 540): HistoryDb {
    return new HistoryDb(new Tables(TABLES), offsetMinutes, null, null);
  }

  /** scope의 기록을 Neo4j(또는 가짜 저장소)에서 불러온다. 직접 쓰기는 커밋마다 차례대로 저장한다(flush가 기다린다).
   *  서버는 GraphWriter로만 쓴다: Neo4j 커밋 뒤에 메모리에 적용한다. */
  static async load(store: GraphStore, scope: string, offsetMinutes = 540, o: { log?: (line: string) => void } = {}): Promise<HistoryDb> {
    const tables = new Tables(TABLES);
    const db = new HistoryDb(tables, offsetMinutes, null, new Persister(store, scope, HISTORY_SPECS));
    await loadTables(store, scope, HISTORY_SPECS, tables);
    db.persister!.attach(tables, o.log);
    return db;
  }

  /** 같은 기록을 읽고 쓰기는 막는 보기(서버 메인 쪽). 쓰면 readonly 오류. */
  readOnly(): HistoryDb {
    return new HistoryDb(this.tables.readOnlyView(), this.offsetMinutes, this.#ev, this.persister);
  }

  /** fn을 트랜잭션 하나로 감싼다(안이면 SAVEPOINT). fn이 던지면 그 안에서 쓴 것만 되돌리고 다시 던진다. */
  tx<T>(fn: () => T): T {
    return this.tables.tx(fn);
  }

  ok(): boolean {
    return !this.#closed && (this.persister?.healthy() ?? true);
  }

  /** 직접 쓴 것이 모두 저장될 때까지 기다린다(저장소가 없으면 바로). 저장이 실패했으면 던진다. */
  async flush(): Promise<void> {
    await this.persister?.flush();
  }

  // ── 날 ──

  /** ms → 시스템 날짜 YYYY-MM-DD: 기록 시간대의 달력 날짜 + 그 시각까지 한 넘김 수(day_skips). 옛 시각은 그때 날짜다. */
  dayOf(ms: number): string {
    let n = 0;
    for (const r of this.tables.rows("day_skips")) if ((r.at_ms as number) <= ms) n++;
    return addDays(calendarDay(ms, this.offsetMinutes), n);
  }

  /** 넘김 전부(시각 차례). */
  skips(): DaySkip[] {
    return [...this.tables.rows("day_skips")].map((r) => ({ atMs: r.at_ms as number, from: r.from_day as string, to: r.to_day as string }))
      .sort((a, b) => a.atMs - b.atMs);
  }

  /** 그날의 [시작, 끝) ms. 넘긴 날은 넘긴 때 시작하고 그다음 달력 자정에 끝난다. */
  rangeOf(day: string): { start: number; end: number } {
    return { start: this.startOf(day), end: this.startOf(addDays(day, 1)) };
  }

  /** dayOf가 처음 day가 되는 ms. 넘김 사이 구간마다, 그 구간의 넘김 수를 뺀 날의 자정과 구간 시작 가운데 늦은 쪽을 본다. */
  private startOf(day: string): number {
    const skips = this.skips();
    for (let i = 0; i <= skips.length; i++) {
      const lo = i === 0 ? -Infinity : skips[i - 1]!.atMs;
      const hi = i === skips.length ? Infinity : skips[i]!.atMs;
      const first = Math.max(lo, Date.parse(`${addDays(day, -i)}T00:00:00Z`) - this.offsetMinutes * 60_000);
      if (first < hi) return first;
    }
    return Infinity;
  }

  /** atMs에 from을 마치고 다음 날로 넘긴다(한 트랜잭션). atMs의 날이 from이 아니면 던진다(두 번 누름).
   *  같은 묶음에서 먼저 들어간, atMs 뒤 from 줄도 새 날로 고친다(events.day = dayOf(at_ms)가 늘 맞게). */
  skipDay(atMs: number, from: string): { from: string; to: string } {
    return this.tx(() => {
      const today = this.dayOf(atMs);
      if (today !== from) throw new Error(`오늘은 ${today}이에요(받은 날 ${from})`);
      const to = addDays(from, 1);
      for (const r of this.tables.rows("day_skips")) if (r.from_day === from || r.to_day === to) throw new Error(`이미 넘긴 날: ${from}`);
      this.tables.put("day_skips", String(atMs), { at_ms: atMs, from_day: from, to_day: to });
      const moved = [...(this.#ev.byDay.get(from) ?? [])].filter((r) => r.at_ms >= atMs);
      for (const r of moved) this.tables.put("events", String(r.id), { ...r, day: to });
      return { from, to };
    });
  }

  // ── 시간축 ──

  add(kind: HistoryKind, atMs: number, text: string, o: { subject?: string; data?: unknown } = {}): void {
    this.tx(() => {
      const id = this.#ev.maxId + 1;
      this.tables.put("events", String(id), { id, at_ms: atMs, day: this.dayOf(atMs), kind, subject: o.subject ?? null, text, data: json(o.data) });
    });
  }

  /** 시각 순(같으면 넣은 순). limit 기본 10,000. */
  list(q: HistoryQuery): HistoryRow[] {
    const limit = q.limit ?? 10_000;
    const kinds = q.kinds?.length ? new Set<string>(q.kinds) : null;
    const keep = (r: EventRow) => (q.since === undefined || r.at_ms >= q.since) && (q.until === undefined || r.at_ms <= q.until)
      && (!q.day || r.day === q.day) && (!kinds || kinds.has(r.kind));
    let pool: EventRow[];
    if (q.day) pool = [...(this.#ev.byDay.get(q.day) ?? [])].sort(byTime);
    else if (kinds && kinds.size <= 4) pool = [...kinds].flatMap((k) => [...(this.#ev.byKind.get(k) ?? [])]).sort(byTime);
    else {
      const start = q.since === undefined ? 0 : this.#ev.from(q.since);
      const end = q.until === undefined ? this.#ev.order.length : this.#ev.from(q.until + 1);
      pool = this.#ev.order.slice(start, end);
    }
    const out: EventRow[] = [];
    if (q.latest) {
      for (let i = pool.length - 1; i >= 0 && out.length < limit; i--) if (keep(pool[i]!)) out.push(pool[i]!);
      out.reverse();
    } else {
      for (const r of pool) { if (out.length >= limit) break; if (keep(r)) out.push(r); }
    }
    return out.map(toRow);
  }

  /** household 줄(세션 · 집 · 사건): id 뒤, 시각 · seq 까지, id 차례로 limit줄. seq가 없는 줄은 고르지 않는다. */
  householdRows(q: HouseholdQuery): HistoryRow[] {
    const untilMs = q.untilMs ?? Number.MAX_SAFE_INTEGER;
    const maxSeq = q.maxSeq ?? Number.MAX_SAFE_INTEGER;
    const rows = [...(this.#ev.bySubject.get(q.session) ?? [])].filter((r) => {
      if (r.kind !== "household" || r.id <= q.afterId || r.at_ms > untilMs) return false;
      const d = dataOf(r);
      return d.home_id === q.home && d.event === q.event && typeof d.seq === "number" && d.seq <= maxSeq;
    }).sort((a, b) => a.id - b.id);
    return rows.slice(0, q.limit).map(toRow);
  }

  /** household 사건 줄(data.event)의 observation, 날 firstDay~lastDay, 시각 차례. */
  #observations<T>(event: string, firstDay: string, lastDay: string): T[] {
    const rows = [...(this.#ev.byKind.get("household") ?? [])]
      .filter((r) => r.day >= firstDay && r.day <= lastDay && dataOf(r).event === event).sort(byTime);
    return rows.map((r) => clone(dataOf(r).observation) as T);
  }

  /** 컵 사건(src/goal/cup.ts, 「컵 사용 관측」 줄): 시스템 날 firstDay~lastDay, 시각 차례. */
  cupEvents(firstDay: string, lastDay: string): CupEvent[] { return this.#observations("cup_observation", firstDay, lastDay); }
  /** TV 시청 종료(「TV 시청 관측」 줄, src/goal/tv-habit.ts). */
  tvHabitEvents(firstDay: string, lastDay: string): TvHabitEvent[] { return this.#observations("tv_habit", firstDay, lastDay); }
  beerEvents(firstDay: string, lastDay: string): BeerEvent[] { return this.#observations("beer_observation", firstDay, lastDay); }

  /** 그날까지 기록이 있는 날(차례). kinds가 없으면 모든 종류. */
  daysUpTo(day: string, kinds: readonly HistoryKind[] = ["detection", "world", "device", "vlm", "yolo", "decision", "execution", "feedback"]): string[] {
    const days = new Set<string>();
    for (const k of kinds) for (const r of this.#ev.byKind.get(k) ?? []) if (r.day <= day) days.add(r.day);
    return [...days].sort();
  }

  /** 그날 종류별 줄 수. */
  counts(day: string): Partial<Record<HistoryKind, number>> {
    const out: Partial<Record<HistoryKind, number>> = {};
    for (const r of this.#ev.byDay.get(day) ?? []) out[r.kind] = (out[r.kind] ?? 0) + 1;
    return out;
  }

  /** 그날 분석 수: VLM 답(vlm 줄 중 이유 없음), VLM 분석 없음(이유 있는 vlm 줄 + VLM도 못 한 yolo 줄), YOLO 분석 없음(yolo 줄). */
  analysisTally(day: string): { vlm: number; vlmMissing: number; yoloMissing: number } {
    let vlm = 0, vlmMissing = 0, yoloMissing = 0;
    for (const r of this.#ev.byDay.get(day) ?? []) {
      const d = dataOf(r);
      if (r.kind === "vlm") { if (d.missing == null) vlm++; else vlmMissing++; }
      else if (r.kind === "yolo") { yoloMissing++; if (d.vlm_missing != null) vlmMissing++; }
    }
    return { vlm, vlmMissing, yoloMissing };
  }

  /** 최근 판단 limit개(시각 순)와 그때 보낸 관찰 텍스트(같은 번호·같은 시각의 pam_text). */
  decisions(limit: number): DecisionRow[] {
    const all = [...(this.#ev.byKind.get("decision") ?? [])].sort(byTime);
    const pam = [...(this.#ev.byKind.get("pam_text") ?? [])];
    return all.slice(Math.max(0, all.length - limit)).map((r) => {
      const sent = pam.filter((p) => p.subject === r.subject && p.at_ms === r.at_ms).sort((a, b) => b.id - a.id)[0];
      const d = dataOf(r) as Partial<Pick<DecisionRow, "seq" | "status" | "prediction" | "memory_version" | "world">>;
      return {
        id: r.subject ?? "", at_ms: r.at_ms, day: r.day, text: r.text, text_sent: sent ? sent.text : null, seq: d.seq ?? 0, status: d.status ?? "failed",
        prediction: clone(d.prediction) ?? null, memory_version: d.memory_version ?? 0, world: clone(d.world) ?? null,
      };
    });
  }

  removeExpiredHouseholdPhotos(cutoffMs: number): void {
    this.tx(() => {
      for (const r of [...(this.#ev.byKind.get("household") ?? [])]) if (r.at_ms <= cutoffMs && dataOf(r).event === "photo") this.tables.del("events", String(r.id));
    });
  }

  // ── 기억 ──

  #memories(): MemoryRow[] {
    return ([...this.tables.rows("memories")] as MemoryRow[]).sort((a, b) => a.version - b.version);
  }

  /** 기억 판본을 저장하고 새 번호를 돌려준다(1부터). appliesDay가 없으면(seed) 어느 날에나 쓸 수 있다. synthetic은 합성 기록(scripts/seed-history.ts)이다. */
  saveMemory(m: { kind: MemoryKind; memory: unknown; day: string | null; appliesDay: string | null; source: MemorySource }): number {
    return this.tx(() => {
      const next = this.nextMemoryVersion();
      this.tables.put("memories", String(next), { version: next, created_ms: Date.now(), day: m.day, applies_day: m.appliesDay, kind: m.kind, memory: json(m.memory), source: m.source });
      return next;
    });
  }

  /** 다음에 저장할 기억 판본 번호(후보 판본까지 센다). */
  nextMemoryVersion(): number {
    let max = 0;
    for (const r of this.tables.rows("memories")) max = Math.max(max, r.version as number);
    return max + 1;
  }

  /** 그날 쓸 수 있는 실행 기억 판본(applies_day가 없거나 그날 이전) 중 가장 새 것. */
  memoryFor(day: string): MemoryVersion | null {
    const r = this.#memories().filter((m) => isExec(m) && (m.applies_day === null || m.applies_day <= day)).at(-1);
    return r ? memoryOut<MemoryVersion>(r) : null;
  }

  /** 가장 새 실행 기억 판본 번호(언제부터 쓰는지와 상관없이). 없으면 null. */
  latestMemoryVersion(): number | null {
    return this.#memories().filter(isExec).at(-1)?.version ?? null;
  }

  /** 실행 기억 판본 하나(후보 판본 번호면 null). */
  memoryVersion(version: number): MemoryVersion | null {
    const r = this.tables.get("memories", String(version)) as MemoryRow | undefined;
    return r && isExec(r) ? memoryOut<MemoryVersion>(r) : null;
  }

  /** 실행 기억 판본 전부(번호 차례). */
  memoryVersions(): MemoryVersion[] {
    return this.#memories().filter(isExec).map((r) => memoryOut<MemoryVersion>(r));
  }

  /** 그날 이전에 저장한 가장 새 후보 판본(applies_day가 없거나 그날 이전): 그날 밤 반성의 입력. 없으면 null. */
  candidatesFor(day: string): CandidateVersion | null {
    const r = this.#memories().filter((m) => m.kind === "fsm_candidates" && (m.applies_day === null || m.applies_day <= day)).at(-1);
    return r ? memoryOut<CandidateVersion>(r) : null;
  }

  /** 밤 저장 하나(한 트랜잭션): 로봇 판본·후보 판본·반성 기록을 함께 쓰고, 어느 하나라도 던지면 모두 되돌린 뒤 다시 던진다.
   *  reflection은 로봇 판본 번호로 반성 기록 줄(시각·글·data)을 만든다. */
  saveNight(o: { day: string; appliesDay: string; robot: unknown; candidates: unknown; kind?: "list" | "fsm"; pin?: () => void; beerRules?: readonly BeerRule[];
    reflection: (robot: number) => { atMs: number; text: string; data: unknown } }): { robot: number; candidates: number } {
    return this.tx(() => {
      const saved = this.night(o.day);
      if (saved) return { robot: saved.robot, candidates: saved.candidates };
      o.pin?.();
      const robot = this.saveMemory({ kind: o.kind ?? "fsm", memory: o.robot, day: o.day, appliesDay: o.appliesDay, source: "reflection" });
      const candidates = o.kind === "list" ? 0
        : this.saveMemory({ kind: "fsm_candidates", memory: o.candidates, day: o.day, appliesDay: o.appliesDay, source: "reflection" });
      const firstDay = addDays(o.day, -29);
      const rows = [...(this.#ev.byKind.get("assistance_outcome") ?? [])].filter((r) => r.day >= firstDay && r.day <= o.day).sort(byTime).map(toRow);
      const end = this.rangeOf(o.day).end;
      const preferences = ([...this.tables.rows("intervention_preferences")] as unknown as InterventionPreference[])
        .filter((p) => p.atMs < end).sort((a, b) => a.atMs - b.atMs || (a.originId < b.originId ? -1 : a.originId > b.originId ? 1 : 0))
        .map((p) => ({ home: p.home, user: p.user, action: p.action, context: p.context, atMs: p.atMs, originId: p.originId }));
      const changes = interventionChanges(rows, preferences, scope => this.interventionAt(scope.home, scope.user, scope, o.day), ms => this.dayOf(ms));
      for (const c of changes) {
        this.tables.put("intervention_policy", tuple(c.home, c.user, c.action, c.context, o.appliesDay, robot),
          { home: c.home, user: c.user, action: c.action, context: c.context, applies_day: o.appliesDay, version: robot, policy: c.policy });
      }
      if (o.beerRules?.length) {
        if (this.tables.has("beer_rules", String(robot))) throw new Error(`beer_rules ${robot}: 이미 있어요`);
        this.tables.put("beer_rules", String(robot), { version: robot, rules: json(o.beerRules) });
      }
      const r = o.reflection(robot);
      this.add("reflection", r.atMs, r.text, { data: r.data });
      this.tables.put("assistance_nights", o.day, { day: o.day, robot, candidates, result: json(r.data) });
      return { robot, candidates };
    });
  }

  beerRules(version: number): BeerRule[] {
    const row = this.tables.get("beer_rules", String(version));
    return row ? clone(row.rules) as BeerRule[] : [];
  }

  night(day: string): { robot: number; candidates: number; result: unknown } | null {
    const row = this.tables.get("assistance_nights", day);
    return row ? { robot: row.robot as number, candidates: row.candidates as number, result: clone(row.result) } : null;
  }

  policyFor(home: string, user: string | null, habit: HabitContext, day: string): Intervention {
    return this.interventionAt(home, user, habit, day)?.policy ?? "default";
  }

  private interventionAt(home: string, user: string | null, habit: HabitContext, day: string): CurrentIntervention | null {
    if (!user || !habit.context) return null;
    const version = this.pinnedMemory(day) ?? this.memoryFor(day)?.version;
    if (version === undefined) return null;
    let best: Row | null = null;
    for (const r of this.tables.rows("intervention_policy")) {
      if (r.home !== home || r.user !== user || r.action !== habit.action || r.context !== habit.context) continue;
      if ((r.applies_day as string) > day || (r.version as number) > version) continue;
      if (!best || (r.applies_day as string) > (best.applies_day as string)
        || (r.applies_day === best.applies_day && (r.version as number) > (best.version as number))) best = r;
    }
    return best ? { policy: best.policy as Intervention, appliesDay: best.applies_day as string } : null;
  }

  hasInterventionPreference(day: string): boolean {
    const { start, end } = this.rangeOf(day);
    for (const r of this.tables.rows("intervention_preferences")) if ((r.atMs as number) >= start && (r.atMs as number) < end) return true;
    return false;
  }

  recordInterventionPreference(p: InterventionPreference): boolean {
    if (!p.originId || !Number.isSafeInteger(p.atMs) || this.policyFor(p.home, p.user, p, this.dayOf(p.atMs)) !== "defer_proactive") return false;
    const key = tuple(p.home, p.user, p.action, p.context, p.originId);
    return this.tx(() => {
      if (this.tables.has("intervention_preferences", key)) return false;
      this.tables.put("intervention_preferences", key, { home: p.home, user: p.user, action: p.action, context: p.context, atMs: p.atMs, originId: p.originId });
      return true;
    });
  }

  /** 그날 판단에 고정한 판본(meta memory_day:<날짜>). */
  pinnedMemory(day: string): number | null {
    const r = this.tables.get("meta", `memory_day:${day}`);
    return r ? Number(r.value) : null;
  }

  /** 그날 판본을 고정한다. 이미 고정한 날은 바꾸지 않는다. replace면 바꾼다(코드의 seed가 바뀌어 seed 판본을 올릴 때만, src/brain/history/reflect.ts). */
  pinMemory(day: string, version: number, replace = false): void {
    const kind = (this.tables.get("memories", String(version)) as MemoryRow | undefined)?.kind;
    if (kind === "fsm_candidates") throw new Error(`memory ${version}: not an execution memory`);
    const key = `memory_day:${day}`;
    this.tx(() => { if (replace || !this.tables.has("meta", key)) this.tables.put("meta", key, { key, value: String(version) }); });
  }

  /** meta 값 하나(없으면 null). */
  meta(key: string): string | null {
    const r = this.tables.get("meta", key);
    return r ? String(r.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.tx(() => this.tables.put("meta", key, { key, value }));
  }

  /** meta 열쇠 전부(차례). */
  metaKeys(prefix = ""): string[] {
    return [...this.tables.rows("meta")].map((r) => String(r.key)).filter((k) => k.startsWith(prefix)).sort();
  }

  // ── 사진 ──

  /** 디스크에 둔 사진 하나(photo 사진 찍기, dataset 시험 자료). 보관 기간이 지나면 retention.sweep이 지운다. */
  addPhoto(p: StoredPhoto): void {
    this.tx(() => {
      this.tables.put("photos", p.id, { id: p.id, at_ms: p.atMs, path: p.path, origin: p.origin });
      this.tables.del("photo_deletions", p.path);
    });
  }

  listPhotos(): StoredPhoto[] {
    return [...this.tables.rows("photos")].map((r) => ({ id: r.id as string, atMs: r.at_ms as number, path: r.path as string, origin: r.origin as StoredPhoto["origin"] }))
      .sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  removePhoto(id: string): void {
    this.tx(() => { this.tables.del("photos", id); });
  }

  queuePhotoDeletion(path: string): void {
    this.tx(() => this.tables.put("photo_deletions", path, { path }));
  }

  queuedPhotoDeletions(): string[] {
    return [...this.tables.entries("photo_deletions")].map(([path]) => path);
  }

  confirmPhotoDeletions(paths: readonly string[]): void {
    this.tx(() => {
      for (const path of paths) this.tables.del("photo_deletions", path);
    });
  }

  /** 합성 기록(scripts/seed-history.ts)만 지운다: data.synthetic이 참인 줄, source가 synthetic인 기억 판본, 그 판본에 고정한 날·넣은 seed 바뀜 표시. 지운 수를 돌려준다. */
  removeSynthetic(): { events: number; memories: number; pins: number } {
    return this.tx(() => {
      const versions = new Set(([...this.tables.rows("memories")] as MemoryRow[]).filter((m) => m.source === "synthetic").map((m) => String(m.version)));
      let pins = 0;
      for (const r of [...this.tables.rows("meta")]) {
        const key = String(r.key);
        if (!versions.has(String(r.value))) continue;
        if (key.startsWith("memory_day:")) { this.tables.del("meta", key); pins++; }
        // 합성 판본에 넣은 seed 바뀜 표시도 지운다(새 합성 기록에 다시 넣는다)
        else if (key.startsWith("seed_patch:")) this.tables.del("meta", key);
      }
      for (const v of versions) this.tables.del("memories", v);
      let events = 0;
      for (const r of [...this.#ev.order]) {
        const s = dataOf(r).synthetic;
        if (s === true || s === 1) { this.tables.del("events", String(r.id)); events++; }
      }
      return { events, memories: versions.size, pins };
    });
  }

  /** Called inside the recorder's envelope transaction, before it acknowledges delivery. */
  recordAssistanceOutcome(outcome: AssistanceOutcome): void {
    const key = tuple(outcome.home, outcome.key.boot, outcome.key.homeEpoch, outcome.key.attemptId);
    this.tx(() => {
      if (this.tables.has("assistance_seen", key)) return;
      this.tables.put("assistance_seen", key, { home: outcome.home, boot: outcome.key.boot, home_epoch: outcome.key.homeEpoch, attempt_id: outcome.key.attemptId });
      this.add("assistance_outcome", outcome.endedMs, `${outcome.action} · ${outcome.execution} · ${outcome.reaction}`,
        { subject: outcome.key.attemptId, data: outcome });
    });
  }

  /** 메시지 하나를 한 번만 쓴다: 처리표에 넣고 write(같은 기록의 add 등)를 한 트랜잭션으로(이미 트랜잭션 안이면 SAVEPOINT). 이미 처리했으면 쓰지 않고 false.
   *  write가 던지면 처리표 줄까지 되돌리고 다시 던진다. */
  once(k: SeenKey, write: () => void): boolean {
    return this.tx(() => {
      const key = tuple(k.topic, k.group, k.key, k.msg);
      if (this.tables.has("bus_seen", key)) return false;
      this.tables.put("bus_seen", key, { boot: k.boot });
      write();
      return true;
    });
  }

  /** 다른 기동의 처리표 줄을 지운다(기록 노드가 시작할 때). */
  forgetOtherBoots(boot: string): void {
    this.tx(() => {
      for (const [key, r] of [...this.tables.entries("bus_seen")]) if (r.boot !== boot) this.tables.del("bus_seen", key);
    });
  }

  /** 가전의 지난 값(없으면 null). */
  deviceLast(id: string): Record<string, unknown> | null {
    const r = this.tables.get("device_last", id);
    return r ? clone(r.twin) as Record<string, unknown> : null;
  }

  setDeviceLast(id: string, twin: Record<string, unknown>): void {
    this.tx(() => this.tables.put("device_last", id, { id, twin: json(twin) }));
  }

  /** 직접 쓴 것을 저장하고 닫는다. 저장소(Neo4j 연결)는 연 쪽이 닫는다. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.persister?.flush().catch(() => { /* 실패는 ok()·로그가 알린다 */ });
  }
}

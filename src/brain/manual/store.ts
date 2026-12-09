import { liveManualMedium, MANUAL_STATES, MANUAL_ACTIONS, MANUAL_SIGNALS } from "../../shared/manual-learning.js";
import type { ManualEntry, ManualFsm, ManualObservation, ManualPolicy, ManualReceipt, ManualReflection, ManualRuntime, ManualSnapshot, ManualVersions } from "../../contract/manual-learning.js";
import { propose } from "./reflection.js";
import { advance, basePolicy, emptyFsm, idle, recordingRef, sourceKey } from "./runtime.js";
import type { Built } from "../userfsm/night.js";
import type { UserFsm } from "../userfsm/fsm.js";
import { withTvVacancyTimer } from "../userfsm/tv-vacancy-policy.js";
import type { FsmJudgment } from "../userfsm/exec.js";
import type { GraphStore } from "../../store/graph.js";
import { loadTables, Persister, type TableSpec } from "../../store/persist.js";
import { Tables, type Row } from "../../store/tables.js";

export const MANUAL_SPECS: readonly TableSpec[] = [
  { table: "manual_entries", label: "ManualEntry" },
  { table: "manual_versions", label: "ManualVersion" },
  { table: "manual_click_aliases", label: "ManualClickAlias" },
  { table: "manual_dispatches", label: "ManualDispatch" },
];
export const USER_FSM_SPECS: readonly TableSpec[] = [
  { table: "userfsm_records", label: "UserFsmRecord" },
  { table: "userfsm_versions", label: "UserFsmVersion" },
];

type LogOptions = { log?: (line: string) => void };
const tuple = (...parts: (number | string)[]): string => JSON.stringify(parts);
const bySeq = (a: Row, b: Row): number => Number(a.seq) - Number(b.seq);
const byVersion = (a: Row, b: Row): number => Number(a.version) - Number(b.version);

class LearningStore {
  protected readonly tables: Tables;
  private persister?: Persister;
  private closing?: Promise<void>;

  protected constructor(private readonly specs: readonly TableSpec[]) {
    this.tables = new Tables(specs.map(spec => spec.table));
  }
  protected async loadRows(store: GraphStore, scope: string, include: (row: Row) => boolean, options: LogOptions): Promise<void> {
    await loadTables(store, scope, this.specs, this.tables, include);
    this.persister = new Persister(store, scope, this.specs);
    this.persister.attach(this.tables, options.log);
  }
  protected transaction<T>(fn: () => T): T {
    if (this.closing) throw new Error("저장소가 닫혔습니다.");
    return this.tables.tx(fn);
  }
  healthy(): boolean { return this.persister?.healthy() ?? true; }
  async flush(): Promise<void> { await this.persister?.flush(); }
  close(): Promise<void> { return this.closing ??= this.flush(); }
}

export class StaleManualCursor extends Error {}
const zero = (): ManualVersions => ({ fsm: 0, policy: 0 });

/** One append-only history for each resident session in each home. Version pairs are committed with the evidence cursor. */
export class ManualLearning extends LearningStore {
  private readonly eventSeq = new Map<string, number>();
  private lastSeq = 0;

  private constructor(readonly session: string, readonly home: string) {
    super(MANUAL_SPECS);
    this.tables.watch("manual_entries", (_key, before, after) => {
      if (before) this.eventSeq.delete(String(before.event_key));
      if (after) {
        const seq = Number(after.seq);
        this.eventSeq.set(String(after.event_key), seq);
        this.lastSeq = Math.max(this.lastSeq, seq);
      } else if (before?.seq === this.lastSeq) {
        this.lastSeq = 0;
        for (const seq of this.eventSeq.values()) this.lastSeq = Math.max(this.lastSeq, seq);
      }
    });
  }
  static memory(session: string, home: string): ManualLearning {
    const manual = new ManualLearning(session, home);
    manual.addBaseline();
    return manual;
  }
  static async load(store: GraphStore, scope: string, session: string, home: string, options: LogOptions = {}): Promise<ManualLearning> {
    const manual = new ManualLearning(session, home);
    await manual.loadRows(store, scope, row => row.home === home && row.session === session, options);
    manual.addBaseline();
    return manual;
  }
  private key(...parts: (number | string)[]): string { return tuple(this.home, this.session, ...parts); }
  private put(table: string, key: string, row: Row): void {
    this.tables.put(table, key, { home: this.home, session: this.session, ...row });
  }
  private addBaseline(): void {
    this.transaction(() => {
      if (!this.tables.has("manual_versions", this.key("fsm", 0))) this.saveVersion("fsm", 0, JSON.stringify(emptyFsm()));
      if (!this.tables.has("manual_versions", this.key("policy", 0))) this.saveVersion("policy", 0, JSON.stringify(basePolicy()));
    });
  }
  private first(): ManualEntry { return { seq: 0, atMs: 0, versions: zero(), runtime: idle() }; }
  get cursor(): number { return this.lastSeq; }
  latest(): ManualEntry { return this.current(); }
  canDispatchFrom(key: string, videoRun?: string): boolean {
    const entry = this.existing("observation:" + key);
    return videoRun ? entry?.videoRun === videoRun : entry?.live === true;
  }
  claimDispatch(id: string, at: number, priorId?: string, enqueue?: () => boolean): boolean {
    return this.transaction(() => {
      const table = "manual_dispatches";
      const key = this.key(id);
      if (this.tables.has(table, key) || (priorId && this.tables.has(table, this.key(priorId)))) return false;
      this.put(table, key, { decision_id: id, at_ms: at, selection_seq: this.cursor });
      if (enqueue && !enqueue()) {
        this.tables.del(table, key);
        return false;
      }
      return true;
    });
  }
  receipt(receipt: ManualReceipt, atMs: number, request: string): ManualEntry | undefined {
    if (!receipt.planId.startsWith("plan:manual-")) return;
    return this.transaction(() => {
      const id = receipt.planId.slice("plan:".length);
      const linked = this.tables.get("manual_dispatches", this.key(id));
      if (!linked) return;
      const key = "receipt:" + JSON.stringify([id,receipt.kind,request]);
      const prior = this.existing(key);
      if (prior) return prior;
      const last = this.current();
      const selected = typeof linked.selection_seq === "number" ? this.entryAt(linked.selection_seq) : undefined;
      return this.save(key, {seq:last.seq + 1, atMs, versions:last.versions, runtime:last.runtime,
        receipt: selected ? {...receipt, selection:{seq:selected.seq,versions:selected.versions}} : receipt});
    });
  }
  tick(now: number, videoRun?: string): void {
    const entry = this.current();
    const timer = entry.runtime.timer;
    if (!timer || timer.dueMs > now) return;
    const start = this.existing("observation:" + timer.id);
    if (!start?.observation || !(videoRun ? start.videoRun === videoRun : start.live)) return;
    this.observe({ atMs: now, actor: "agent", signal: "timeout", target: timer.target, scene: start.observation.scene,
      timerId: timer.id, evidence: { ref: timer.id, medium: "clock", offsetMs: timer.dueMs } }, start.videoRun ?? true);
  }
  private current(): ManualEntry { return this.entryAt(this.cursor) ?? this.first(); }
  private entryAt(seq: number): ManualEntry | undefined {
    const row = this.tables.get("manual_entries", this.key(seq));
    return row ? JSON.parse(String(row.entry)) : undefined;
  }
  private existing(key: string): ManualEntry | undefined {
    const seq = this.eventSeq.get(key);
    return seq === undefined ? undefined : this.entryAt(seq);
  }
  private save(key: string, entry: ManualEntry): ManualEntry {
    if (this.eventSeq.has(key)) throw new StaleManualCursor("같은 원본 기록이 이미 있습니다.");
    this.put("manual_entries", this.key(entry.seq), { seq: entry.seq, event_key: key, entry: JSON.stringify(entry) });
    return entry;
  }
  private version(kind: "fsm", id: number): ManualFsm;
  private version(kind: "policy", id: number): ManualPolicy;
  private version(kind: "fsm" | "policy", id: number): ManualFsm | ManualPolicy {
    const row = this.tables.get("manual_versions", this.key(kind, id));
    if (!row) throw new StaleManualCursor("저장된 판본이 없습니다.");
    return JSON.parse(String(row.body));
  }
  private saveVersion(kind: "fsm" | "policy", version: number, body: string): void {
    this.put("manual_versions", this.key(kind, version), { kind, version, body });
  }
  private revision(kind: "fsm" | "policy", previous: number, old: ManualFsm | ManualPolicy, next: ManualFsm | ManualPolicy): number {
    const body = JSON.stringify(next);
    if (body === JSON.stringify(old)) return previous;
    let latest = 0;
    for (const row of this.tables.rows("manual_versions")) {
      if (row.kind !== kind) continue;
      if (row.body === body) return Number(row.version);
      latest = Math.max(latest, Number(row.version));
    }
    const version = latest + 1;
    this.saveVersion(kind, version, body);
    return version;
  }
  snapshot(seq?: number): ManualSnapshot {
    const cursor = seq ?? this.cursor;
    const entries: ManualEntry[] = [...this.tables.rows("manual_entries")]
      .filter(row => Number(row.seq) <= cursor).sort(bySeq).map(row => JSON.parse(String(row.entry)));
    const last = entries.at(-1) ?? this.first();
    if (last.seq !== cursor) throw new StaleManualCursor("저장된 시점이 없습니다.");
    return { session: this.session, home: this.home, seq: last.seq, versions: last.versions, fsm: this.version("fsm",last.versions.fsm), policy: this.version("policy",last.versions.policy),
      catalog: { states: MANUAL_STATES, signals: MANUAL_SIGNALS, actions: MANUAL_ACTIONS }, runtime: last.runtime, entries };
  }
  private lastObservation(): ManualObservation | undefined {
    for (let seq = this.cursor; seq > 0; seq--) {
      const row = this.tables.get("manual_entries", this.key(seq));
      if (row && String(row.event_key).startsWith("observation:")) return this.entryAt(seq)?.observation;
    }
  }
  observe(o: ManualObservation, execution: boolean | string = liveManualMedium(o.evidence.medium)): ManualEntry {
    return this.transaction(() => {
      const key = "observation:" + sourceKey(o);
      const duplicate = this.existing(key);
      if (duplicate) {
        const prior = duplicate.observation!;
        const recording = (medium: ManualObservation["evidence"]["medium"]) => medium === "video" || medium === "external";
        if (prior.actor !== o.actor || (prior.evidence.medium !== o.evidence.medium && !(recording(prior.evidence.medium) && recording(o.evidence.medium))))
          throw new StaleManualCursor("같은 원본 기록에 다른 행동 주체나 출처가 들어왔습니다.");
        return duplicate;
      }
      let last = this.current();
      // Capture clocks and wall-clock reflection clicks are independent. Enforce order between observations.
      const previousObservation = this.lastObservation();
      if (previousObservation && o.atMs < previousObservation.atMs) throw new StaleManualCursor("앞선 관찰보다 이른 시각입니다.");
      const ref = recordingRef(o);
      if (previousObservation && ref && (previousObservation.scene !== o.scene ||
        (recordingRef(previousObservation) && recordingRef(previousObservation) !== ref))) last = { ...last, runtime: idle() };
      const fsm = this.version("fsm", last.versions.fsm);
      const policy = this.version("policy", last.versions.policy);
      const timer = last.runtime.timer;
      if (timer && o.signal !== "timeout" && o.atMs > timer.dueMs) {
        const start = this.existing("observation:" + timer.id);
        if (start?.observation && !start.live && !start.videoRun) {
          const timeout: ManualObservation = {atMs:timer.dueMs,signal:"timeout",actor:"agent",target:timer.target,scene:start.observation.scene,timerId:timer.id,
            evidence:{ref:timer.id,offsetMs:timer.dueMs,medium:"clock"}};
          last = this.save("observation:" + sourceKey(timeout), {seq:last.seq+1,atMs:timeout.atMs,observation:timeout,versions:last.versions,runtime:advance(last.runtime,fsm,policy,timeout)});
        }
      }
      const runtime = advance(last.runtime, fsm, policy, o, execution);
      return this.save(key, { seq: last.seq+1, atMs: o.atMs, observation: o, versions: last.versions, runtime,
        ...(typeof execution === "string" ? {videoRun:execution} : execution ? {live:true} : {}) });
    });
  }
  replayBoundary(boundary: NonNullable<ManualEntry["replayBoundary"]>, atMs: number): ManualEntry {
    return this.transaction(() => {
      const key = "offline-frame:" + JSON.stringify([boundary.evidence.ref, boundary.edge]);
      const prior = this.existing(key);
      if (prior) return prior;
      const last = this.current();
      return this.save(key, {seq:last.seq+1, atMs, versions:last.versions,
        runtime:boundary.edge === "first" ? idle() : last.runtime, replayBoundary:boundary});
    });
  }
  reflect(requestId: string, expectedSeq: number, now: number, evidenceSeqs?: ReadonlySet<number>): ManualEntry {
    return this.transaction(() => {
      const key = "reflect:" + requestId;
      const duplicate = this.existing(key);
      if (duplicate) {
        if (duplicate.seq !== expectedSeq + 1) throw new StaleManualCursor("다른 입력에 사용한 요청 번호입니다.");
        return duplicate;
      }
      const old = this.snapshot();
      const last = old.entries.at(-1);
      const alias = this.tables.get("manual_click_aliases", this.key(key));
      if (alias) {
        const linked = this.entryAt(Number(alias.seq));
        if (expectedSeq !== alias.expected_seq || !linked) throw new StaleManualCursor("다른 입력에 사용한 요청 번호입니다.");
        return linked;
      }
      if (last?.reflection && (expectedSeq === old.seq || expectedSeq + 1 === old.seq)) {
        this.put("manual_click_aliases", this.key(key), { event_key: key, expected_seq: expectedSeq, seq: last.seq });
        return last;
      }
      if (expectedSeq !== old.seq) throw new StaleManualCursor("새 관찰이 들어왔습니다. 지금 시점을 다시 확인하세요.");
      const reviewed = evidenceSeqs ? old.entries.filter(e => evidenceSeqs.has(e.seq)) : old.entries;
      const proposal = propose(reviewed, old.versions, old.fsm, old.policy);
      const versions = { fsm: this.revision("fsm", old.versions.fsm, old.fsm, proposal.fsm), policy: this.revision("policy", old.versions.policy, old.policy, proposal.policy) };
      const reflection: ManualReflection = { before: old.versions, after: versions, evidence: proposal.evidence, reason: proposal.reason,
        comparisons: proposal.comparisons, independentValidation: proposal.independentValidation,
        evaluation: "offline_replay", executionEntries: reviewed.filter(e => !!e.receipt).map(e => e.seq), reviewedEvidence: proposal.reviewedEvidence };
      return this.save(key, { seq: old.seq+1, atMs: now, versions, runtime: this.atRevision(old.runtime, proposal.fsm), reflection });
    });
  }
  private atRevision(old: ManualRuntime, fsm: ManualFsm): ManualRuntime {
    const runtime = structuredClone(old);
    runtime.decision = null;
    if (runtime.current && !fsm.states.includes(runtime.current)) runtime.current = null;
    if (runtime.timer && !fsm.edges.some(e => e.from === runtime.timer!.state && e.action === "start_timer")) runtime.timer = null;
    if (runtime.cup && !fsm.states.includes("drinking")) runtime.cup.pending = false;
    return runtime;
  }
  restore(requestId: string, expectedSeq: number, versions: ManualVersions, now: number): ManualEntry {
    return this.transaction(() => {
      const key = "restore:" + requestId;
      const duplicate = this.existing(key);
      if (duplicate) {
        if (duplicate.seq !== expectedSeq+1 || duplicate.versions.fsm !== versions.fsm || duplicate.versions.policy !== versions.policy) throw new StaleManualCursor("다른 복원에 사용한 요청 번호입니다.");
        return duplicate;
      }
      const old = this.snapshot();
      if (old.seq !== expectedSeq) throw new StaleManualCursor("지금 시점이 달라졌습니다.");
      if (!(versions.fsm === 0 && versions.policy === 0) && !old.entries.some(e => e.versions.fsm === versions.fsm && e.versions.policy === versions.policy))
        throw new StaleManualCursor("함께 적용된 적이 없는 판본입니다.");
      const runtime = this.atRevision(old.runtime, this.version("fsm", versions.fsm));
      return this.save(key, { seq: old.seq+1, atMs: now, versions, runtime, restore: versions });
    });
  }
}

/** 밤 자기반성이 만든 사용자 FSM 판본 하나. 판본 0은 첫날의 빈 FSM이다. */
export interface UserFsmVersion { version: number; day: number; fsm: UserFsm; tries: number; kept: boolean; errors: string[]; atMs: number; migration?: "tv_vacancy_timer" }
const EMPTY_VERSION: UserFsmVersion = { version: 0, day: 0, fsm: { states: [] }, tries: 0, kept: false, errors: [], atMs: 0 };

/** 집마다 사용자 FSM 판본과 그날 판단 기록. 날은 밤마다 넘어간다: 지금 날 = 마지막 판본의 날 + 1(처음은 1일, 빈 FSM). */
export class UserFsmVersions extends LearningStore {
  private readonly recordKeys = new Set<string>();
  private recordSeq = 0;
  private latestVersion = 0;

  private constructor(readonly home: string) {
    super(USER_FSM_SPECS);
  }
  static memory(home: string): UserFsmVersions { return new UserFsmVersions(home); }
  static async load(store: GraphStore, scope: string, home: string, options: LogOptions = {}): Promise<UserFsmVersions> {
    const versions = new UserFsmVersions(home);
    await versions.loadRows(store, scope, row => row.home === home, options);
    for (const row of versions.tables.rows("userfsm_versions"))
      versions.latestVersion = Math.max(versions.latestVersion, Number(row.version));
    for (const row of versions.tables.rows("userfsm_records")) {
      versions.recordKeys.add(String(row.event_key));
      versions.recordSeq = Math.max(versions.recordSeq, Number(row.seq));
    }
    return versions;
  }
  /** 지금 날(1부터). */
  day(): number { return this.latest().day + 1; }
  /** 지금 쓰는 판본(아직 밤이 없으면 판본 0의 빈 FSM). */
  latest(): UserFsmVersion {
    const row = this.tables.get("userfsm_versions", tuple(this.home, this.latestVersion));
    return row ? JSON.parse(String(row.body)) : structuredClone(EMPTY_VERSION);
  }
  migrateTvVacancyTimer(atMs: number): UserFsmVersion {
    return this.transaction(() => {
      const previous = this.latest();
      const fsm = withTvVacancyTimer(previous.fsm);
      if (fsm === previous.fsm) return previous;
      const version: UserFsmVersion = {
        ...previous, version: previous.version + 1, fsm, atMs, migration: "tv_vacancy_timer",
      };
      this.insert(version);
      return version;
    });
  }
  versions(): UserFsmVersion[] {
    return [...this.tables.rows("userfsm_versions")].sort(byVersion).map(row => JSON.parse(String(row.body)));
  }
  /** 낮 판단 하나를 지금 날 기록에 더한다. 같은 판단이 다시 오면 한 번만 둔다. */
  record(j: FsmJudgment): void {
    this.transaction(() => {
      const key = JSON.stringify([j.observed_ms, j.trigger, j.happened]);
      if (this.recordKeys.has(key)) return;
      const seq = this.recordSeq + 1;
      this.tables.put("userfsm_records", tuple(this.home, seq),
        { home: this.home, day: this.day(), seq, event_key: key, judgment: JSON.stringify(j) });
      this.recordKeys.add(key);
      this.recordSeq = seq;
    });
  }
  records(day: number): FsmJudgment[] {
    return [...this.tables.rows("userfsm_records")].filter(row => row.day === day)
      .sort(bySeq).map(row => JSON.parse(String(row.judgment)));
  }
  /** 지금 날 밤에 만든 FSM을 그날 판본으로 저장한다(나온 판본 그대로). 다음 날로 넘어간다. */
  save(built: Built, atMs: number): UserFsmVersion {
    return this.transaction(() => {
      const last = this.latest();
      const v: UserFsmVersion = { version: last.version + 1, day: last.day + 1, fsm: built.fsm, tries: built.tries, kept: built.kept, errors: built.errors, atMs };
      this.insert(v);
      return v;
    });
  }
  private insert(version: UserFsmVersion): void {
    this.tables.put("userfsm_versions", tuple(this.home, version.version),
      { home: this.home, version: version.version, body: JSON.stringify(version) });
    this.latestVersion = version.version;
  }
}

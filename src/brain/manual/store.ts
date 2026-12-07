import { DatabaseSync } from "node:sqlite";
import { liveManualMedium, MANUAL_STATES, MANUAL_ACTIONS, MANUAL_SIGNALS } from "../../shared/manual-learning.js";
import type { ManualEntry, ManualFsm, ManualObservation, ManualPolicy, ManualReceipt, ManualReflection, ManualRuntime, ManualSnapshot, ManualVersions } from "../../contract/manual-learning.js";
import { propose } from "./reflection.js";
import { advance, basePolicy, emptyFsm, idle, recordingRef, sourceKey } from "./runtime.js";
import type { Built } from "../userfsm/night.js";
import type { UserFsm } from "../userfsm/fsm.js";
import { withTvVacancyTimer } from "../userfsm/tv-vacancy-policy.js";
import type { FsmJudgment } from "../userfsm/exec.js";

export class StaleManualCursor extends Error {}
const zero = (): ManualVersions => ({ fsm: 0, policy: 0 });

/** One append-only history for each resident session in each home. Version pairs are committed with the evidence cursor. */
export class ManualLearning {
  private readonly db: DatabaseSync;
  private readonly scope: string;
  constructor(path: string, readonly session: string, readonly home: string) {
    this.scope = JSON.stringify([home, session]);
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS manual_entries (
        scope TEXT NOT NULL, seq INTEGER NOT NULL, event_key TEXT NOT NULL, entry TEXT NOT NULL,
        PRIMARY KEY(scope,seq), UNIQUE(scope,event_key));
      CREATE TABLE IF NOT EXISTS manual_versions (
        scope TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(scope,kind,version));
      CREATE TABLE IF NOT EXISTS manual_click_aliases (
        scope TEXT NOT NULL, event_key TEXT NOT NULL, expected_seq INTEGER NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY(scope,event_key));
      CREATE TABLE IF NOT EXISTS manual_dispatches (
        scope TEXT NOT NULL, decision_id TEXT NOT NULL, at_ms INTEGER NOT NULL, selection_seq INTEGER,
        PRIMARY KEY(scope,decision_id));`);
    this.transaction(() => {
      if (!this.db.prepare("PRAGMA table_info(manual_dispatches)").all().some(column => column.name === "selection_seq"))
        this.db.exec("ALTER TABLE manual_dispatches ADD COLUMN selection_seq INTEGER");
      const add = this.db.prepare("INSERT OR IGNORE INTO manual_versions VALUES(?,?,0,?)");
      add.run(this.scope, "fsm", JSON.stringify(emptyFsm()));
      add.run(this.scope, "policy", JSON.stringify(basePolicy()));
    });
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const v = fn();
      this.db.exec("COMMIT");
      return v;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  private first(): ManualEntry { return { seq: 0, atMs: 0, versions: zero(), runtime: idle() }; }
  get cursor(): number {
    return Number(this.db.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM manual_entries WHERE scope=?").get(this.scope)!.seq);
  }
  latest(): ManualEntry { return this.current(); }
  canDispatchFrom(key: string, videoRun?: string): boolean {
    const entry = this.existing("observation:" + key);
    return videoRun ? entry?.videoRun === videoRun : entry?.live === true;
  }
  claimDispatch(id: string, at: number, priorId?: string, enqueue?: () => boolean): boolean {
    return this.transaction(() => {
      if (priorId && this.db.prepare("SELECT 1 FROM manual_dispatches WHERE scope=? AND decision_id=?").get(this.scope, priorId)) return false;
      const result = this.db.prepare("INSERT OR IGNORE INTO manual_dispatches (scope,decision_id,at_ms,selection_seq) VALUES(?,?,?,?)").run(this.scope,id,at,this.cursor);
      if (!result.changes) return false;
      if (enqueue && !enqueue()) {
        this.db.prepare("DELETE FROM manual_dispatches WHERE scope=? AND decision_id=?").run(this.scope, id);
        return false;
      }
      return true;
    });
  }
  receipt(receipt: ManualReceipt, atMs: number, request: string): ManualEntry | undefined {
    if (!receipt.planId.startsWith("plan:manual-")) return;
    return this.transaction(() => {
      const id = receipt.planId.slice("plan:".length);
      const linked = this.db.prepare("SELECT e.entry FROM manual_dispatches d LEFT JOIN manual_entries e ON e.scope=d.scope AND e.seq=d.selection_seq WHERE d.scope=? AND d.decision_id=?").get(this.scope, id);
      if (!linked) return;
      const key = "receipt:" + JSON.stringify([id,receipt.kind,request]);
      const prior = this.existing(key);
      if (prior) return prior;
      const last = this.current();
      const selected: ManualEntry | undefined = linked.entry ? JSON.parse(String(linked.entry)) : undefined;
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
  private current(): ManualEntry {
    const row = this.db.prepare("SELECT entry FROM manual_entries WHERE scope=? ORDER BY seq DESC LIMIT 1").get(this.scope);
    return row ? JSON.parse(String(row.entry)) : this.first();
  }
  private existing(key: string): ManualEntry | undefined {
    const row = this.db.prepare("SELECT entry FROM manual_entries WHERE scope=? AND event_key=?").get(this.scope, key);
    return row ? JSON.parse(String(row.entry)) : undefined;
  }
  private save(key: string, entry: ManualEntry): ManualEntry {
    this.db.prepare("INSERT INTO manual_entries VALUES(?,?,?,?)").run(this.scope, entry.seq, key, JSON.stringify(entry));
    return entry;
  }
  private version(kind: "fsm", id: number): ManualFsm;
  private version(kind: "policy", id: number): ManualPolicy;
  private version(kind: "fsm" | "policy", id: number): ManualFsm | ManualPolicy {
    const row = this.db.prepare("SELECT body FROM manual_versions WHERE scope=? AND kind=? AND version=?").get(this.scope, kind, id);
    if (!row) throw new StaleManualCursor("저장된 판본이 없습니다.");
    return JSON.parse(String(row.body));
  }
  private revision(kind: string, previous: number, old: ManualFsm | ManualPolicy, next: ManualFsm | ManualPolicy): number {
    const body = JSON.stringify(next);
    if (body === JSON.stringify(old)) return previous;
    const existing = this.db.prepare("SELECT version FROM manual_versions WHERE scope=? AND kind=? AND body=?").get(this.scope, kind, body);
    if (existing) return Number(existing.version);
    const version = Number(this.db.prepare("SELECT MAX(version)+1 AS n FROM manual_versions WHERE scope=? AND kind=?").get(this.scope, kind)!.n);
    this.db.prepare("INSERT INTO manual_versions VALUES(?,?,?,?)").run(this.scope, kind, version, body);
    return version;
  }
  snapshot(seq?: number): ManualSnapshot {
    const cursor = seq ?? this.current().seq;
    const entries: ManualEntry[] = this.db.prepare("SELECT entry FROM manual_entries WHERE scope=? AND seq<=? ORDER BY seq").all(this.scope, cursor).map(row => JSON.parse(String(row.entry)));
    const last = entries.at(-1) ?? this.first();
    if (last.seq !== cursor) throw new StaleManualCursor("저장된 시점이 없습니다.");
    return { session: this.session, home: this.home, seq: last.seq, versions: last.versions, fsm: this.version("fsm",last.versions.fsm), policy: this.version("policy",last.versions.policy),
      catalog: { states: MANUAL_STATES, signals: MANUAL_SIGNALS, actions: MANUAL_ACTIONS }, runtime: last.runtime, entries };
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
      const previous = this.db.prepare("SELECT entry FROM manual_entries WHERE scope=? AND event_key LIKE 'observation:%' ORDER BY seq DESC LIMIT 1").get(this.scope);
      const previousObservation = previous && (JSON.parse(String(previous.entry)) as ManualEntry).observation;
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
      const alias = this.db.prepare("SELECT expected_seq, seq FROM manual_click_aliases WHERE scope=? AND event_key=?").get(this.scope, key);
      if (alias) {
        if (expectedSeq !== Number(alias.expected_seq)) throw new StaleManualCursor("다른 입력에 사용한 요청 번호입니다.");
        return old.entries[Number(alias.seq) - 1]!;
      }
      if (last?.reflection && (expectedSeq === old.seq || expectedSeq + 1 === old.seq)) {
        this.db.prepare("INSERT INTO manual_click_aliases VALUES(?,?,?,?)").run(this.scope, key, expectedSeq, last.seq);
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
  close(): void { this.db.close(); }
}

/** 밤 자기반성이 만든 사용자 FSM 판본 하나. 판본 0은 첫날의 빈 FSM이다. */
export interface UserFsmVersion { version: number; day: number; fsm: UserFsm; tries: number; kept: boolean; errors: string[]; atMs: number; migration?: "tv_vacancy_timer" }
const EMPTY_VERSION: UserFsmVersion = { version: 0, day: 0, fsm: { states: [] }, tries: 0, kept: false, errors: [], atMs: 0 };

/** 집마다 사용자 FSM 판본과 그날 판단 기록. 날은 밤마다 넘어간다: 지금 날 = 마지막 판본의 날 + 1(처음은 1일, 빈 FSM). */
export class UserFsmVersions {
  private readonly db: DatabaseSync;
  constructor(path: string, readonly home: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS userfsm_records (
        home TEXT NOT NULL, day INTEGER NOT NULL, seq INTEGER NOT NULL, event_key TEXT NOT NULL, judgment TEXT NOT NULL,
        PRIMARY KEY(home,seq), UNIQUE(home,event_key));
      CREATE TABLE IF NOT EXISTS userfsm_versions (
        home TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(home,version));`);
  }
  /** 지금 날(1부터). */
  day(): number { return this.latest().day + 1; }
  /** 지금 쓰는 판본(아직 밤이 없으면 판본 0의 빈 FSM). */
  latest(): UserFsmVersion {
    const row = this.db.prepare("SELECT body FROM userfsm_versions WHERE home=? ORDER BY version DESC LIMIT 1").get(this.home);
    return row ? JSON.parse(String(row.body)) : structuredClone(EMPTY_VERSION);
  }
  migrateTvVacancyTimer(atMs: number): UserFsmVersion {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.latest();
      const fsm = withTvVacancyTimer(previous.fsm);
      const version = fsm === previous.fsm ? previous : {
        ...previous, version: previous.version + 1, fsm, atMs, migration: "tv_vacancy_timer" as const,
      };
      if (version !== previous) this.insert(version);
      this.db.exec("COMMIT");
      return version;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  versions(): UserFsmVersion[] {
    return this.db.prepare("SELECT body FROM userfsm_versions WHERE home=? ORDER BY version").all(this.home).map((r) => JSON.parse(String(r.body)));
  }
  /** 낮 판단 하나를 지금 날 기록에 더한다. 같은 판단이 다시 오면 한 번만 둔다. */
  record(j: FsmJudgment): void {
    const key = JSON.stringify([j.observed_ms, j.trigger, j.happened]);
    const seq = Number(this.db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS n FROM userfsm_records WHERE home=?").get(this.home)!.n);
    this.db.prepare("INSERT OR IGNORE INTO userfsm_records VALUES(?,?,?,?,?)").run(this.home, this.day(), seq, key, JSON.stringify(j));
  }
  records(day: number): FsmJudgment[] {
    return this.db.prepare("SELECT judgment FROM userfsm_records WHERE home=? AND day=? ORDER BY seq").all(this.home, day).map((r) => JSON.parse(String(r.judgment)));
  }
  /** 지금 날 밤에 만든 FSM을 그날 판본으로 저장한다(나온 판본 그대로). 다음 날로 넘어간다. */
  save(built: Built, atMs: number): UserFsmVersion {
    const last = this.latest();
    const v: UserFsmVersion = { version: last.version + 1, day: last.day + 1, fsm: built.fsm, tries: built.tries, kept: built.kept, errors: built.errors, atMs };
    this.insert(v);
    return v;
  }
  private insert(version: UserFsmVersion): void {
    this.db.prepare("INSERT INTO userfsm_versions VALUES(?,?,?)").run(this.home, version.version, JSON.stringify(version));
  }
  close(): void { this.db.close(); }
}

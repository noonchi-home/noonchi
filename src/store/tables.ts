// 메모리 표: 기록 DB · 수동 학습 저장소가 읽고 쓰는 줄. 표마다 열쇠 → 줄(복사본).
// 쓰기는 tx 안에서만 한다: 바깥 tx는 트랜잭션, 안쪽 tx는 SAVEPOINT(던지면 그 안에서 바꾼 것만 되돌린다).
// 바깥 tx가 끝나면 onCommit(바뀐 줄)을 부른다(저장 큐가 Neo4j로 보낸다, src/store/persist.ts).
// capture는 쓴 것을 바뀜으로 모아 돌려주고 표는 되돌려 둔다: GraphWriter가 Neo4j 커밋 뒤에 apply로 다시 적용한다(커밋 전에는 아무도 못 본다).
export type Row = Record<string, unknown>;
/** 줄 하나의 바뀜: row가 null이면 지웠다. */
export interface Change { table: string; key: string; row: Row | null }
type Watcher = (key: string, before: Row | undefined, after: Row | undefined) => void;
type Undo = { table: string; key: string; before: Row | undefined };

const copy = (r: Row): Row => structuredClone(r);

class Shared {
  readonly data = new Map<string, Map<string, Row>>();
  readonly watchers = new Map<string, Watcher[]>();
  constructor(names: readonly string[]) { for (const n of names) this.data.set(n, new Map()); }
}

export class Tables {
  readonly #s: Shared;
  readonly readOnly: boolean;
  #journal: Undo[] = [];
  #depth = 0;
  #capturing = false;
  onCommit: ((changes: Change[]) => void) | null = null;
  /** 바뀐 것이 있었던 바깥 커밋 수(붙잡기 포함). */
  commits = 0;

  constructor(names: readonly string[], shared?: Shared, readOnly = false) {
    this.#s = shared ?? new Shared(names);
    this.readOnly = readOnly;
  }

  /** 같은 줄을 읽고 쓰기는 막는 보기(서버 메인 스레드의 읽기 쪽, 쓰기는 기록 쓰기 하나만 한다). */
  readOnlyView(): Tables { return new Tables([], this.#s, true); }

  #table(name: string): Map<string, Row> {
    const t = this.#s.data.get(name);
    if (!t) throw new Error(`없는 표: ${name}`);
    return t;
  }

  get(table: string, key: string): Row | undefined { return this.#table(table).get(key); }
  has(table: string, key: string): boolean { return this.#table(table).has(key); }
  size(table: string): number { return this.#table(table).size; }
  /** 넣은 차례(읽는 쪽이 고치지 않는다). */
  rows(table: string): IterableIterator<Row> { return this.#table(table).values(); }
  entries(table: string): IterableIterator<[string, Row]> { return this.#table(table).entries(); }

  /** 줄이 바뀔 때마다(되돌리기 · apply · load 포함) 부른다: 색인을 맞춘다. */
  watch(table: string, fn: Watcher): void {
    this.#table(table);
    const list = this.#s.watchers.get(table) ?? [];
    list.push(fn);
    this.#s.watchers.set(table, list);
  }

  #set(table: string, key: string, row: Row | undefined): void {
    const t = this.#table(table);
    const before = t.get(key);
    if (row === undefined) t.delete(key); else t.set(key, row);
    for (const w of this.#s.watchers.get(table) ?? []) w(key, before, row);
  }

  #writable(): void {
    if (this.readOnly) throw new Error("attempt to write a readonly database(읽기 전용 기록 DB)");
    if (this.#depth === 0) throw new Error("기록 표는 트랜잭션(tx) 안에서만 쓴다");
  }

  put(table: string, key: string, row: Row): void {
    this.#writable();
    this.#journal.push({ table, key, before: this.#table(table).get(key) });
    this.#set(table, key, copy(row));
  }

  del(table: string, key: string): boolean {
    this.#writable();
    const t = this.#table(table);
    if (!t.has(key)) return false;
    this.#journal.push({ table, key, before: t.get(key) });
    this.#set(table, key, undefined);
    return true;
  }

  #rollback(mark: number): void {
    while (this.#journal.length > mark) {
      const u = this.#journal.pop()!;
      this.#set(u.table, u.key, u.before);
    }
  }

  /** 마지막 줄이 처음 줄과 다른 것만 바뀜으로 모은다. */
  #changes(from: number): Change[] {
    const first = new Map<string, Undo>();
    for (const u of this.#journal.slice(from)) {
      const id = `${u.table}\u0000${u.key}`;
      if (!first.has(id)) first.set(id, u);
    }
    const out: Change[] = [];
    for (const u of first.values()) {
      const now = this.#table(u.table).get(u.key);
      if (now === u.before) continue;
      if (now === undefined && u.before === undefined) continue;
      out.push({ table: u.table, key: u.key, row: now === undefined ? null : now });
    }
    return out;
  }

  tx<T>(fn: () => T): T {
    if (this.readOnly) this.#writable();
    const mark = this.#journal.length;
    const outer = this.#depth === 0;
    this.#depth++;
    let value: T;
    try {
      value = fn();
    } catch (e) {
      this.#depth--;
      this.#rollback(mark);
      throw e;
    }
    this.#depth--;
    if (outer) {
      const changes = this.#changes(0);
      if (changes.length) this.commits++;
      if (this.#capturing) {
        // 붙잡기: 바뀜만 들고 표는 되돌린다(Neo4j 커밋 뒤 apply)
        this.#rollback(0);
        this.#captured = changes;
      } else {
        this.#journal = [];
        this.onCommit?.(changes);
      }
    }
    return value;
  }

  #captured: Change[] = [];

  /** fn을 트랜잭션 하나로 돌려 바뀐 줄을 모으고, 표는 fn 전으로 되돌린다. 트랜잭션 안에서는 부를 수 없다. */
  capture<T>(fn: () => T): { value: T; changes: Change[] } {
    if (this.#depth > 0) throw new Error("capture는 트랜잭션 밖에서만 부른다");
    this.#capturing = true;
    this.#captured = [];
    try {
      const value = this.tx(fn);
      return { value, changes: this.#captured };
    } finally {
      this.#capturing = false;
      this.#captured = [];
    }
  }

  /** 저장이 끝난 바뀜을 표에 적용한다(onCommit 없음). 같은 줄 객체를 둔다. */
  apply(changes: readonly Change[]): void {
    for (const c of changes) this.#set(c.table, c.key, c.row === null ? undefined : c.row);
  }
}

// 표 ↔ 그래프: 표마다 Neo4j 라벨 하나. 줄 하나가 노드 하나(src/store/graph.ts).
// Persister.save: 바뀜을 한 트랜잭션으로 저장(GraphWriter는 커밋 뒤에 표에 적용한다).
// Persister.attach: 표가 커밋할 때마다 차례대로 저장한다(write-behind: 수동 학습 · 사용자 FSM 판본 · 오프라인 스크립트).
// 실패한 바뀜은 버리지 않고 다음 저장에 합쳐 다시 보낸다. flush는 저장을 기다리고, 남은 실패를 알린다.
import type { GraphStore, NodeChange } from "./graph.js";
import type { Change, Row, Tables } from "./tables.js";

export interface TableSpec { readonly table: string; readonly label: string }

/** 바뀜 → 노드. specs에 없는 표(기록 DB의 bus_seen처럼 그 기동 동안만 쓰는 표)는 저장하지 않는다. */
export function toNodes(specs: readonly TableSpec[], changes: readonly Change[]): NodeChange[] {
  const label = new Map(specs.map((s) => [s.table, s.label]));
  return changes.flatMap((c) => { const l = label.get(c.table); return l ? [{ label: l, key: c.key, props: c.row }] : []; });
}

/** 그 scope에서 고른 줄을 표에 넣는다(onCommit 없이). */
export async function loadTables(store: GraphStore, scope: string, specs: readonly TableSpec[], into: Tables,
  include?: (row: Row) => boolean): Promise<void> {
  for (const s of specs) {
    const nodes = await store.load(scope, s.label);
    const selected = include ? nodes.filter(n => include(n.props)) : nodes;
    // 열쇠 차례(숫자는 수 차례)로 넣는다: 기록 줄은 번호 차례가 거의 시각 차례라 색인이 뒤에 붙이기만 한다
    selected.sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
    into.apply(selected.map((n) => ({ table: s.table, key: n.key, row: n.props })));
  }
}

export class Persister {
  #chain: Promise<void> = Promise.resolve();
  #pending = new Map<string, Change>();
  #error: Error | null = null;

  constructor(readonly store: GraphStore, readonly scope: string, readonly specs: readonly TableSpec[]) {}

  async save(changes: readonly Change[]): Promise<void> {
    const nodes = toNodes(this.specs, changes);
    if (!nodes.length) return;
    await this.store.save(this.scope, nodes);
  }

  /** 표의 커밋마다 저장한다. 실패는 log에 남기고 healthy()가 false가 된다. */
  attach(t: Tables, log: (line: string) => void = () => {}): void {
    t.onCommit = (changes) => {
      for (const c of changes) this.#pending.set(`${c.table}\u0000${c.key}`, c);
      this.#chain = this.#chain.then(async () => {
        if (!this.#pending.size) return;
        const batch = [...this.#pending.values()];
        this.#pending.clear();
        try {
          await this.save(batch);
          this.#error = null;
        } catch (e) {
          // 그 사이 새로 바뀐 줄이 우선이다: 없는 줄만 되돌려 넣는다
          for (const c of batch) { const id = `${c.table}\u0000${c.key}`; if (!this.#pending.has(id)) this.#pending.set(id, c); }
          this.#error = e instanceof Error ? e : new Error(String(e));
          log(`Neo4j 저장 실패(${this.scope}): ${this.#error.message}`);
        }
      });
    };
  }

  healthy(): boolean { return this.#error === null; }

  /** 대기 중인 저장이 끝날 때까지 기다린다. 저장되지 않은 줄이 있으면 같은 실패를 계속 알린다. */
  async flush(): Promise<void> {
    let chain: Promise<void>;
    do {
      chain = this.#chain;
      await chain;
    } while (chain !== this.#chain);
    if (this.#error) throw this.#error;
  }
}

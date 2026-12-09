// 표 ↔ 그래프: 표마다 Neo4j 라벨 하나. 줄 하나가 노드 하나(src/store/graph.ts).
// Persister.save: 바뀜을 한 트랜잭션으로 저장(GraphWriter는 커밋 뒤에 표에 적용한다).
// Persister.attach: 표가 커밋할 때마다 차례대로 저장한다(write-behind: 수동 학습 · 사용자 FSM 판본 · 오프라인 스크립트).
// 실패한 바뀜은 버리지 않고 다음 저장에 합쳐 다시 보낸다. flush는 그때까지의 저장을 기다리고, 실패가 있었으면 던진다.
import type { GraphStore, NodeChange } from "./graph.js";
import type { Change, Tables } from "./tables.js";

export interface TableSpec { readonly table: string; readonly label: string }

function labelOf(specs: readonly TableSpec[], table: string): string {
  const s = specs.find((x) => x.table === table);
  if (!s) throw new Error(`그래프 라벨이 없는 표: ${table}`);
  return s.label;
}

export const toNodes = (specs: readonly TableSpec[], changes: readonly Change[]): NodeChange[] =>
  changes.map((c) => ({ label: labelOf(specs, c.table), key: c.key, props: c.row }));

/** 그 scope의 줄을 모두 표에 넣는다(onCommit 없이). */
export async function loadTables(store: GraphStore, scope: string, specs: readonly TableSpec[], into: Tables): Promise<void> {
  for (const s of specs) {
    const nodes = await store.load(scope, s.label);
    into.apply(nodes.map((n) => ({ table: s.table, key: n.key, row: n.props })));
  }
}

export class Persister {
  #chain: Promise<void> = Promise.resolve();
  #pending = new Map<string, Change>();
  #error: Error | null = null;
  #healthy = true;

  constructor(readonly store: GraphStore, readonly scope: string, readonly specs: readonly TableSpec[]) {}

  async save(changes: readonly Change[]): Promise<void> {
    if (!changes.length) return;
    await this.store.save(this.scope, toNodes(this.specs, changes));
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
          this.#healthy = true;
        } catch (e) {
          // 그 사이 새로 바뀐 줄이 우선이다: 없는 줄만 되돌려 넣는다
          for (const c of batch) { const id = `${c.table}\u0000${c.key}`; if (!this.#pending.has(id)) this.#pending.set(id, c); }
          this.#healthy = false;
          this.#error = e instanceof Error ? e : new Error(String(e));
          log(`Neo4j 저장 실패(${this.scope}): ${this.#error.message}`);
        }
      });
    };
  }

  healthy(): boolean { return this.#healthy; }

  /** 지금까지의 저장을 기다린다. 그 사이 실패가 있었으면 던진다(한 번만). */
  async flush(): Promise<void> {
    await this.#chain;
    const e = this.#error;
    this.#error = null;
    if (e) throw e;
  }
}
